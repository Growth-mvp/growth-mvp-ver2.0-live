import 'server-only';
import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { settleLiveSession } from '@/lib/server/gptLiveQuota';
import { closeLiveSessionViaSideband } from '@/lib/server/gptLiveSideband';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const BATCH_SIZE = 10;
const MAX_AGE_MS = 3 * 60 * 60 * 1000;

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
 * 既存インフラ（Supabase Cron の pg_net 呼び出し）から定期的に呼ぶ。
 */
export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'unavailable' }, { status: 503 });

  const admin = getSupabaseAdmin();
  const now = Date.now();
  const { data, error } = await admin
    .from('gpt_live_sessions')
    .select('reservation_id, user_id, live_session_id, settlement')
    .neq('settlement', 'settled')
    .not('live_session_id', 'is', null)
    .lt('expires_at', new Date(now).toISOString())
    .gt('created_at', new Date(now - MAX_AGE_MS).toISOString())
    .order('expires_at', { ascending: true })
    .limit(BATCH_SIZE);
  if (error) {
    console.error('[live-sweep] candidate lookup failed', error.message);
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  const result = { checked: 0, settled: 0, unconfirmed: 0 };
  for (const row of data ?? []) {
    result.checked += 1;
    const closed = await closeLiveSessionViaSideband({ liveSessionId: row.live_session_id as string, apiKey });
    const status = await settleLiveSession(admin, {
      reservationId: row.reservation_id as string,
      userId: row.user_id as string,
      actualSeconds: closed.closed ? closed.seconds : null,
    });
    if (status === 'settled') result.settled += 1;
    else if (status === 'unconfirmed') result.unconfirmed += 1;
  }
  return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
}
