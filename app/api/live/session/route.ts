import 'server-only';
import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer, requireMembership, assertCompanyScopeByStrategyId } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { bindLiveSession, extendLiveHeartbeat, reserveLiveSession, settleLiveSession, type LiveDenyReason } from '@/lib/server/gptLiveQuota';
import { closeLiveSessionViaSideband } from '@/lib/server/gptLiveSideband';
import { gptLiveCompanyAllowed, liveLimitsFor } from '@/lib/server/gptLiveConfig';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const requestSchema = z.object({
  companyId: z.string().trim().min(1).max(100),
  strategyId: z.string().trim().min(1).max(100),
  requestId: z.string().uuid(),
  sdp: z.string().min(1).max(100_000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8_000) })).max(9).optional(),
});

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.GPT_LIVE_MODEL || 'gpt-live-1.1';
  if (!apiKey || process.env.GPT_LIVE_ENABLED !== 'true') {
    return NextResponse.json({ error: 'voice_unavailable' }, { status: 503 });
  }

  const userId = await getAuthUserIdFromBearer(getSupabaseAdmin(), request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  const { companyId, strategyId, requestId, sdp, history = [] } = parsed.data;
  if (!gptLiveCompanyAllowed(companyId)) return NextResponse.json({ error: 'voice_unavailable' }, { status: 403 });
  const limits = liveLimitsFor(companyId);
  if (!limits) return NextResponse.json({ error: 'voice_unavailable' }, { status: 503 });

  const admin = getSupabaseAdmin();
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership || membership.companyId !== companyId) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    await assertCompanyScopeByStrategyId(admin, membership, strategyId);
  } catch {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const reservationId = randomUUID();
  const reservation = await reserveLiveSession(admin, { companyId, userId, strategyId, requestId, reservationId }, limits);
  if (!reservation.ok) {
    const status = reservationStatus(reservation.reason);
    return NextResponse.json({ error: reservation.reason }, { status });
  }

  try {
    const response = await fetch('https://api.openai.com/v1/live/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session: {
          model,
          idle_timeout_s: 30,
          wake_policy: { type: 'speech' },
          instructions: [
            'あなたはGROWTH SHIFTのAI経営コンサルタントの音声窓口です。短い相づちと自然な日本語で、通常よりやや速いテンポではきはきと会話してください。経営判断、自社の数値や登録情報、操作方法に関する質問は、あなたが推測して答えないでください。「確認します」と一言伝え、バックエンドの結果が届くまで待ってください。結果が届いたら、その要点を分かりやすく話してください。データを保存したり変更したりはできません。保存や変更が必要なときは、画面の操作を案内してください。',
            history.length ? `直近のテキスト対話です。文脈の理解に使い、利用者が新しい質問をするまでは繰り返さないでください。\n${history.map((message) => `${message.role === 'user' ? '利用者' : 'AI'}: ${message.content}`).join('\n')}` : '',
          ].filter(Boolean).join('\n\n'),
          delegation: { type: 'client' },
          audio: { output: { voice: 'shida' } },
        },
        transport: { type: 'webrtc', sdp },
      }),
      cache: 'no-store',
    });
    if (!response.ok) {
      const upstream = await response.json().catch(() => null) as { error?: { type?: string; code?: string; message?: string } } | null;
      console.error('[live-session] upstream error', { status: response.status, type: upstream?.error?.type, code: upstream?.error?.code, message: upstream?.error?.message?.slice(0, 300) });
      // 4xx は OpenAI がセッションを作らなかったことを示すため、予約を返金して枠を解放する。
      // 5xx は作成された可能性を排除できないため、予約を残す（安全側）。
      if (response.status >= 400 && response.status < 500) {
        await settleLiveSession(admin, { reservationId, userId, actualSeconds: 0 });
      } else {
        await recordUnconfirmedStart(companyId, userId, strategyId, reservationId, 'upstream_error');
      }
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    const result = await response.json() as { session?: { id?: string }; transport?: { sdp?: string } };
    if (typeof result.transport?.sdp !== 'string' || typeof result.session?.id !== 'string') {
      await recordUnconfirmedStart(companyId, userId, strategyId, reservationId, 'invalid_response');
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    const liveSessionId = result.session.id;
    let bound = await bindLiveSession(admin, { reservationId, userId, liveSessionId });
    if (!bound) bound = await bindLiveSession(admin, { reservationId, userId, liveSessionId });
    if (!bound) {
      // OpenAI のセッションは確かに作られているため、閉じて確認できた利用量で精算する。確認できなければ予約を残す。
      const closed = await closeLiveSessionViaSideband({ liveSessionId, apiKey });
      if (closed.closed) {
        await settleLiveSession(admin, { reservationId, userId, actualSeconds: closed.seconds });
      } else {
        await recordUnconfirmedStart(companyId, userId, strategyId, reservationId, 'bind_failed_close_unconfirmed', liveSessionId);
      }
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 503 });
    }
    await extendLiveHeartbeat(admin, { reservationId, userId });
    await logAuditEvent({
      companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_START',
      targetType: 'strategy',
      targetId: strategyId,
      metadata: { reservationId },
    });
    return NextResponse.json(
      { sdp: result.transport.sdp, reservationId, maxSeconds: reservation.reservedSeconds },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('[live-session] request failed', error);
    await recordUnconfirmedStart(companyId, userId, strategyId, reservationId, 'request_failed');
    return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
  }
}

async function recordUnconfirmedStart(
  companyId: string,
  userId: string,
  strategyId: string,
  reservationId: string,
  reason: string,
  liveSessionId?: string,
) {
  await logAuditEvent({
    companyId,
    actorUserId: userId,
    action: 'GPT_LIVE_START_UNCONFIRMED',
    targetType: 'strategy',
    targetId: strategyId,
    metadata: { reservationId, reason, ...(liveSessionId ? { liveSessionId } : {}) },
  });
}

function reservationStatus(reason: LiveDenyReason): number {
  if (reason === 'unavailable') return 503;
  if (reason === 'forbidden') return 403;
  if (reason === 'duplicate') return 409;
  return 429;
}

