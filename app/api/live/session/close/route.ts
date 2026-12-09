import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { findLiveReservation, settleLiveSession } from '@/lib/server/gptLiveQuota';
import { closeLiveSessionViaSideband } from '@/lib/server/gptLiveSideband';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const requestSchema = z.object({ reservationId: z.string().uuid() });

/**
 * 利用者の終了要求を受け、サーバーから OpenAI のセッションを終了して最終利用量で精算する。
 * ブラウザから送られた利用時間は使わない。OpenAI の終了を確認できなければ予約のまま計上する。
 */
export async function POST(request: Request) {
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  const reservationId = parsed.data.reservationId;

  const record = await findLiveReservation(admin, { reservationId, userId });
  if (!record) return NextResponse.json({ ok: true, status: 'not_found' }, { headers: { 'Cache-Control': 'no-store' } });
  if (record.settlement === 'settled') {
    return NextResponse.json({ ok: true, status: 'already_settled' }, { headers: { 'Cache-Control': 'no-store' } });
  }

  let actualSeconds: number | null = null;
  const apiKey = process.env.OPENAI_API_KEY;
  if (record.liveSessionId && apiKey) {
    const closed = await closeLiveSessionViaSideband({ liveSessionId: record.liveSessionId, apiKey });
    if (closed.closed) actualSeconds = closed.seconds;
    else console.warn('[live-close] openai close not confirmed', { reason: closed.reason });
  }

  const status = await settleLiveSession(admin, { reservationId, userId, actualSeconds });
  if (status === 'settled') {
    await logAuditEvent({
      companyId: record.companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_END',
      metadata: { reservationId, seconds: actualSeconds, source: 'openai_session_closed' },
    });
  } else if (status === 'unconfirmed') {
    await logAuditEvent({
      companyId: record.companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_UNCONFIRMED',
      metadata: { reservationId },
    });
  }
  return NextResponse.json({ ok: true, status }, { headers: { 'Cache-Control': 'no-store' } });
}
