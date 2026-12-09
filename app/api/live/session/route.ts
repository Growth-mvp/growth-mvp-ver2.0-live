import 'server-only';
import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer, requireMembership, assertCompanyScopeByStrategyId } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { bindLiveSession, reserveLiveSession, type LiveDenyReason } from '@/lib/server/gptLiveQuota';
import { closeLiveSessionViaSideband } from '@/lib/server/gptLiveSideband';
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

function featureEnabledFor(companyId: string): boolean {
  if (process.env.GPT_LIVE_ENABLED !== 'true') return false;
  const allowedCompanies = (process.env.GPT_LIVE_COMPANY_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  return allowedCompanies.includes(companyId);
}

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.GPT_LIVE_MODEL || 'gpt-live-1.1';
  if (!apiKey || !featureEnabledForCompanyFromConfig()) {
    return NextResponse.json({ error: 'voice_unavailable' }, { status: 503 });
  }

  const userId = await getAuthUserIdFromBearer(getSupabaseAdmin(), request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  const { companyId, strategyId, requestId, sdp, history = [] } = parsed.data;
  if (!featureEnabledFor(companyId)) return NextResponse.json({ error: 'voice_unavailable' }, { status: 403 });

  const admin = getSupabaseAdmin();
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership || membership.companyId !== companyId) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    await assertCompanyScopeByStrategyId(admin, membership, strategyId);
  } catch {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const reservationId = randomUUID();
  const reservation = await reserveLiveSession(admin, { companyId, userId, strategyId, requestId, reservationId });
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
            'あなたはGROWTH SHIFTのAI経営コンサルタントです。短い相づちと自然な日本語で会話してください。経営判断、自社情報、操作方法に関する相談は consult_existing_ai を必ず使い、結果が返るまで回答を作らないでください。自社固有の数値や登録情報を推測しないでください。画面表示やデータ変更が必要なときは既存アプリの機能に案内し、自分で保存したと伝えないでください。',
            history.length ? `直近のテキスト対話です。文脈の理解に使い、利用者が新しい質問をするまでは繰り返さないでください。\n${history.map((message) => `${message.role === 'user' ? '利用者' : 'AI'}: ${message.content}`).join('\n')}` : '',
          ].filter(Boolean).join('\n\n'),
          delegation: { type: 'client' },
          tools: [{
            type: 'function',
            name: 'consult_existing_ai',
            description: 'GROWTH SHIFTの既存AI経営コンサルタントへ相談し、認証済みの会社情報を踏まえた回答を得ます。',
            parameters: {
              type: 'object',
              properties: { query: { type: 'string', description: '利用者の相談内容と必要な会話文脈' } },
              required: ['query'],
              additionalProperties: false,
            },
          }],
        },
        transport: { type: 'webrtc', sdp },
      }),
      cache: 'no-store',
    });
    if (!response.ok) {
      console.error('[live-session] upstream error', { status: response.status });
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    const result = await response.json() as { session?: { id?: string }; transport?: { sdp?: string } };
    if (typeof result.transport?.sdp !== 'string' || typeof result.session?.id !== 'string') {
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    const liveSessionId = result.session.id;
    const bound = await bindLiveSession(admin, { reservationId, userId, liveSessionId });
    if (!bound) {
      await closeLiveSessionViaSideband({ liveSessionId, apiKey });
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 503 });
    }
    await logAuditEvent({
      companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_START',
      targetType: 'strategy',
      targetId: strategyId,
      metadata: { reservationId },
    });
    return NextResponse.json(
      { sdp: result.transport.sdp, reservationId },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    console.error('[live-session] request failed', error);
    return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
  }
}

function reservationStatus(reason: LiveDenyReason): number {
  if (reason === 'unavailable') return 503;
  if (reason === 'forbidden') return 403;
  if (reason === 'duplicate') return 409;
  return 429;
}

function featureEnabledForCompanyFromConfig(): boolean {
  return process.env.GPT_LIVE_ENABLED === 'true' && Boolean(process.env.GPT_LIVE_COMPANY_IDS?.trim());
}
