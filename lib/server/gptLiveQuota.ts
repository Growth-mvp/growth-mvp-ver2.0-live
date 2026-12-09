import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export const SESSION_MAX_SECONDS = 30 * 60;
const LIVE_HEARTBEAT_WINDOW_SECONDS = 3 * 60;

export type LiveLimits = {
  maxConcurrentUser: number;
  maxConcurrentCompany: number;
  monthlySecondsUser: number;
  monthlySecondsCompany: number;
};

export type LiveDenyReason =
  | 'concurrency_user'
  | 'concurrency_company'
  | 'quota_user'
  | 'quota_company'
  | 'duplicate'
  | 'forbidden'
  | 'unavailable';

export type LiveReserveResult =
  | { ok: true; reservationId: string; reservedSeconds: number }
  | { ok: false; reason: LiveDenyReason };

const DENY_REASONS: ReadonlySet<string> = new Set<LiveDenyReason>([
  'concurrency_user',
  'concurrency_company',
  'quota_user',
  'quota_company',
  'duplicate',
  'forbidden',
]);

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function readLiveLimits(env: Record<string, string | undefined> = process.env): LiveLimits {
  return {
    maxConcurrentUser: positiveInt(env.GPT_LIVE_MAX_CONCURRENT_USER, 1),
    maxConcurrentCompany: positiveInt(env.GPT_LIVE_MAX_CONCURRENT_COMPANY, 5),
    monthlySecondsUser: positiveInt(env.GPT_LIVE_MONTHLY_MINUTES_USER, 60) * 60,
    monthlySecondsCompany: positiveInt(env.GPT_LIVE_MONTHLY_MINUTES_COMPANY, 600) * 60,
  };
}

/**
 * 開始時に最大時間を予約する。返金はしない。判定と記録は DB 関数（gpt_live_reserve）が1トランザクションで行う。
 * requestId は開始要求ごとに利用者（クライアント）が発行し、再送を一度だけ計上するために使う。
 */
export async function reserveLiveSession(
  admin: SupabaseClient,
  input: { companyId: string; userId: string; strategyId: string; requestId: string; reservationId: string },
  limits: LiveLimits = readLiveLimits(),
): Promise<LiveReserveResult> {
  const { data, error } = await admin.rpc('gpt_live_reserve', {
    p_reservation_id: input.reservationId,
    p_request_id: input.requestId,
    p_company_id: input.companyId,
    p_user_id: input.userId,
    p_strategy_id: input.strategyId,
    p_reserved_seconds: SESSION_MAX_SECONDS,
    p_max_user_open: limits.maxConcurrentUser,
    p_max_company_open: limits.maxConcurrentCompany,
    p_monthly_seconds_user: limits.monthlySecondsUser,
    p_monthly_seconds_company: limits.monthlySecondsCompany,
    p_allow_partial: true,
  });
  if (error) {
    console.error('[gpt-live-quota] reserve failed', error.message);
    return { ok: false, reason: 'unavailable' };
  }
  if (typeof data === 'string' && DENY_REASONS.has(data)) return { ok: false, reason: data as LiveDenyReason };
  if (data !== 'ok') return { ok: false, reason: 'unavailable' };
  const { data: row, error: readError } = await admin
    .from('gpt_live_sessions')
    .select('reserved_seconds')
    .eq('reservation_id', input.reservationId)
    .maybeSingle();
  if (readError || typeof row?.reserved_seconds !== 'number') {
    console.error('[gpt-live-quota] reserved seconds lookup failed', readError?.message);
    return { ok: false, reason: 'unavailable' };
  }
  return { ok: true, reservationId: input.reservationId, reservedSeconds: row.reserved_seconds as number };
}

export type LiveSettlement = 'open' | 'unconfirmed' | 'settled';

export type LiveReservationRecord = {
  companyId: string;
  liveSessionId: string | null;
  settlement: LiveSettlement;
};

/** OpenAI のセッションIDを予約に結び付ける。結び付けに失敗したら false（この予約は精算できない扱いになる）。 */
export async function bindLiveSession(
  admin: SupabaseClient,
  input: { reservationId: string; userId: string; liveSessionId: string },
): Promise<boolean> {
  const { data, error } = await admin.rpc('gpt_live_bind_session', {
    p_reservation_id: input.reservationId,
    p_user_id: input.userId,
    p_live_session_id: input.liveSessionId,
  });
  if (error) {
    console.error('[gpt-live-quota] bind failed', error.message);
    return false;
  }
  return data === true;
}

/** 利用者本人の予約を読む。他人の予約は見えない。 */
export async function findLiveReservation(
  admin: SupabaseClient,
  input: { reservationId: string; userId: string },
): Promise<LiveReservationRecord | null> {
  const { data, error } = await admin
    .from('gpt_live_sessions')
    .select('company_id, live_session_id, settlement')
    .eq('reservation_id', input.reservationId)
    .eq('user_id', input.userId)
    .maybeSingle();
  if (error || !data) {
    if (error) console.error('[gpt-live-quota] lookup failed', error.message);
    return null;
  }
  return { companyId: data.company_id as string, liveSessionId: data.live_session_id as string | null, settlement: data.settlement as LiveSettlement };
}

/**
 * 精算する。actualSeconds は OpenAI の session.closed から得た値、確認できなければ null。
 * 戻り値は DB 関数の結果（settled / unconfirmed / already_settled / not_found）。
 */
export async function settleLiveSession(
  admin: SupabaseClient,
  input: { reservationId: string; userId: string; actualSeconds: number | null },
): Promise<string> {
  const { data, error } = await admin.rpc('gpt_live_settle', {
    p_reservation_id: input.reservationId,
    p_user_id: input.userId,
    p_actual_seconds: input.actualSeconds,
  });
  if (error) {
    console.error('[gpt-live-quota] settle failed', error.message);
    return 'error';
  }
  return typeof data === 'string' ? data : 'error';
}

const LIVE_HEARTBEAT_GRACE_SECONDS = 60;

/**
 * 利用者の端末が最後に生きていた時刻の推定。
 * 記録があればそれを使う。記録が無く、期限が「作成＋予約秒数」のままなら延長されていない（最後の確認は不明）ので null。
 * それ以外は、ハートビートが期限を最終確認時刻の3分後へ延ばしたものとして、期限から3分引く。
 */
export function lastKnownLiveAt(input: {
  createdAt: string;
  expiresAt: string | null;
  reservedSeconds: number;
  lastHeartbeatAt: string | null;
}): string | null {
  if (input.lastHeartbeatAt) return input.lastHeartbeatAt;
  const created = Date.parse(input.createdAt);
  const expires = input.expiresAt ? Date.parse(input.expiresAt) : NaN;
  if (!Number.isFinite(created) || !Number.isFinite(expires)) return null;
  if (Math.abs(expires - created - input.reservedSeconds * 1000) <= 2000) return null;
  return new Date(expires - LIVE_HEARTBEAT_WINDOW_SECONDS * 1000).toISOString();
}

/**
 * OpenAI の利用量を取得できない予約の、保守的な利用時間。
 * 端末の最終確認時刻が分からない予約は、予約した最大時間を使う（根拠なく短く見積もらない）。
 */
export function provisionalLiveSeconds(input: { createdAt: string; lastKnownAt: string | null; reservedSeconds: number }): number {
  const reserved = Math.max(0, Math.floor(input.reservedSeconds));
  if (!input.lastKnownAt) return reserved;
  const created = Date.parse(input.createdAt);
  const last = Date.parse(input.lastKnownAt);
  if (!Number.isFinite(created) || !Number.isFinite(last)) return reserved;
  const seconds = Math.ceil((last - created) / 1000) + LIVE_HEARTBEAT_GRACE_SECONDS;
  return Math.max(0, Math.min(reserved, seconds));
}

/** OpenAI のセッションを終了できなかった回数と初回時刻を記録する（暫定精算の根拠）。記録できなければ null。 */
export async function noteLiveCloseRefused(admin: SupabaseClient, reservationId: string): Promise<{ count: number; firstAt: string } | null> {
  const { data: row, error } = await admin
    .from('gpt_live_sessions')
    .select('close_refused_count, close_refused_first_at')
    .eq('reservation_id', reservationId)
    .maybeSingle();
  if (error || !row) return null;
  const count = Number(row.close_refused_count ?? 0) + 1;
  const firstAt = typeof row.close_refused_first_at === 'string' ? row.close_refused_first_at : new Date().toISOString();
  const { error: updateError } = await admin
    .from('gpt_live_sessions')
    .update({ close_refused_count: count, close_refused_first_at: firstAt })
    .eq('reservation_id', reservationId)
    .in('settlement', ['open', 'unconfirmed']);
  if (updateError) {
    console.error('[gpt-live-quota] refusal note failed', updateError.message);
    return null;
  }
  return { count, firstAt };
}

/** OpenAI の利用量を取得できない予約を、保守的な秒数で暫定精算する。確定精算とは settlement_basis で区別する。 */
export async function settleLiveSessionProvisional(
  admin: SupabaseClient,
  input: { reservationId: string; userId: string; provisionalSeconds: number },
): Promise<string> {
  const { data, error } = await admin.rpc('gpt_live_settle_provisional', {
    p_reservation_id: input.reservationId,
    p_user_id: input.userId,
    p_provisional_seconds: input.provisionalSeconds,
  });
  if (error) {
    console.error('[gpt-live-quota] provisional settle failed', error.message);
    return 'error';
  }
  return typeof data === 'string' ? data : 'error';
}

/**
 * 利用者の端末が生きている間だけ期限（expires_at）を延ばす。期限は予約の最大時間（作成時刻＋予約秒数）を超えない。
 * 最大時間を過ぎた予約は延長せず、回収ジョブが期限切れとして OpenAI 側を閉じる。
 * 最終ハートビート時刻は別に記録する（列が無くても期限の延長は行う）。
 */
export async function extendLiveHeartbeat(admin: SupabaseClient, input: { reservationId: string; userId: string }): Promise<boolean> {
  const { data: row, error: readError } = await admin
    .from('gpt_live_sessions')
    .select('created_at, reserved_seconds')
    .eq('reservation_id', input.reservationId)
    .eq('user_id', input.userId)
    .eq('settlement', 'open')
    .maybeSingle();
  if (readError || !row) {
    if (readError) console.error('[gpt-live-quota] heartbeat lookup failed', readError.message);
    return false;
  }
  const now = Date.now();
  const hardDeadline = Date.parse(String(row.created_at)) + Number(row.reserved_seconds) * 1000;
  if (!Number.isFinite(hardDeadline) || now >= hardDeadline) return false;
  const deadline = Math.min(now + LIVE_HEARTBEAT_WINDOW_SECONDS * 1000, hardDeadline);
  const { data, error } = await admin
    .from('gpt_live_sessions')
    .update({ expires_at: new Date(deadline).toISOString() })
    .eq('reservation_id', input.reservationId)
    .eq('user_id', input.userId)
    .eq('settlement', 'open')
    .select('reservation_id');
  if (error) {
    console.error('[gpt-live-quota] heartbeat failed', error.message);
    return false;
  }
  if ((data?.length ?? 0) > 0) {
    const { error: recordError } = await admin
      .from('gpt_live_sessions')
      .update({ last_heartbeat_at: new Date(now).toISOString() })
      .eq('reservation_id', input.reservationId)
      .eq('user_id', input.userId);
    if (recordError) console.error('[gpt-live-quota] heartbeat time not recorded', recordError.message);
  }
  return (data?.length ?? 0) > 0;
}
