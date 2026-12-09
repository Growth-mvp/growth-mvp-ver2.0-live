import 'server-only';
import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import {
  lastKnownLiveAt,
  noteLiveCloseRefused,
  provisionalLiveSeconds,
  settleLiveSession,
  settleLiveSessionProvisional,
} from '@/lib/server/gptLiveQuota';
import { closeLiveSessionViaSideband } from '@/lib/server/gptLiveSideband';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FRESH_WINDOW_MS = 3 * 60 * 60 * 1000;
const RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FRESH_BATCH = 10;
const RETRY_BATCH = 5;
// OpenAI のセッションを終了できないことが、この期間に複数回確認できた予約だけを暫定精算する
const PROVISIONAL_MIN_REFUSALS = 3;
const PROVISIONAL_AFTER_MS = 10 * 60 * 1000;

function authorized(request: Request): boolean {
  const secret = process.env.GPT_LIVE_SWEEP_SECRET;
  const header = request.headers.get('authorization') ?? '';
  if (!secret || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * 期限切れで精算されていない予約のOpenAIセッションを、サーバーから終了させて精算する。
 * 確定精算（OpenAI が利用量を返した）と暫定精算（終了を複数回確認できたが利用量は取得できない）を区別して記録する。
 */
export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  const admin = getSupabaseAdmin();
  const now = Date.now();
  // 直近の記録を優先し、確認できなかった古い記録は別枠で少しずつ再試行する（古い記録が枠を占有しないように）
  const fresh = await dueSessions(admin, now, now - FRESH_WINDOW_MS, null, FRESH_BATCH);
  const older = await dueSessions(admin, now, now - RETRY_WINDOW_MS, now - FRESH_WINDOW_MS, RETRY_BATCH);
  if (fresh.error || older.error) {
    console.error('[live-sweep] candidate lookup failed', (fresh.error ?? older.error)?.message);
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  const result = { checked: 0, settled: 0, provisional: 0, unconfirmed: 0 };
  for (const row of [...(fresh.data ?? []), ...(older.data ?? [])]) {
    result.checked += 1;
    const reservationId = row.reservation_id as string;
    const userId = row.user_id as string;
    const companyId = row.company_id as string;
    const liveSessionId = row.live_session_id as string;

    const closed = await closeLiveSessionViaSideband({ liveSessionId, apiKey });
    if (closed.closed) {
      const status = await settleLiveSession(admin, { reservationId, userId, actualSeconds: closed.seconds });
      if (status === 'settled') result.settled += 1;
      continue;
    }

    const refusal = await noteLiveCloseRefused(admin, reservationId);
    if (
      refusal &&
      refusal.count >= PROVISIONAL_MIN_REFUSALS &&
      now - Date.parse(refusal.firstAt) >= PROVISIONAL_AFTER_MS
    ) {
      const reservedSeconds = Number(row.reserved_seconds ?? 0);
      const lastKnownAt = lastKnownLiveAt({
        createdAt: String(row.created_at),
        expiresAt: typeof row.expires_at === 'string' ? row.expires_at : null,
        reservedSeconds,
        lastHeartbeatAt: typeof row.last_heartbeat_at === 'string' ? row.last_heartbeat_at : null,
      });
      const provisionalSeconds = provisionalLiveSeconds({ createdAt: String(row.created_at), lastKnownAt, reservedSeconds });
      const status = await settleLiveSessionProvisional(admin, { reservationId, userId, provisionalSeconds });
      if (status === 'settled_provisional') {
        result.provisional += 1;
        await logAuditEvent({
          companyId,
          actorUserId: userId,
          action: 'GPT_LIVE_PROVISIONAL_SETTLED',
          metadata: {
            reservationId,
            liveSessionId,
            basis: 'provisional_heartbeat',
            reason: 'openai_usage_unavailable',
            provisionalSeconds,
            reservedSeconds,
            createdAt: row.created_at,
            lastKnownAt,
            refusalCount: refusal.count,
            firstRefusedAt: refusal.firstAt,
          },
        });
        continue;
      }
    }

    if (refusal && refusal.count === 1) {
      await logAuditEvent({
        companyId,
        actorUserId: userId,
        action: 'GPT_LIVE_RECONCILE_UNCONFIRMED',
        metadata: { reservationId, liveSessionId, reason: 'openai_close_not_confirmed', firstRefusedAt: refusal.firstAt },
      });
    }
    const status = await settleLiveSession(admin, { reservationId, userId, actualSeconds: null });
    if (status === 'unconfirmed') result.unconfirmed += 1;
  }
  return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
}

function dueSessions(admin: ReturnType<typeof getSupabaseAdmin>, now: number, createdAfter: number, createdBefore: number | null, limit: number) {
  let query = admin
    .from('gpt_live_sessions')
    .select('reservation_id, company_id, user_id, live_session_id, settlement, created_at, expires_at, reserved_seconds, last_heartbeat_at')
    .neq('settlement', 'settled')
    .not('live_session_id', 'is', null)
    .lt('expires_at', new Date(now).toISOString())
    .gt('created_at', new Date(createdAfter).toISOString());
  if (createdBefore !== null) query = query.lt('created_at', new Date(createdBefore).toISOString());
  return query.order('expires_at', { ascending: true }).limit(limit);
}
