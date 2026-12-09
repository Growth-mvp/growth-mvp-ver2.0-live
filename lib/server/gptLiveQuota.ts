import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export const SESSION_MAX_SECONDS = 30 * 60;

export type LiveLimits = {
  maxConcurrentUser: number;
  maxConcurrentCompany: number;
  monthlySecondsUser: number;
  monthlySecondsCompany: number;
};

export type LiveDenyReason = 'concurrency_user' | 'concurrency_company' | 'quota_user' | 'quota_company' | 'unavailable';

export type LiveReserveResult =
  | { ok: true; reservationId: string }
  | { ok: false; reason: LiveDenyReason };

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

/** 開始時に最大時間を予約する。返金はしない。判定と記録は DB 関数（gpt_live_reserve）が1トランザクションで行う。 */
export async function reserveLiveSession(
  admin: SupabaseClient,
  input: { companyId: string; userId: string; strategyId: string; reservationId: string },
  limits: LiveLimits = readLiveLimits(),
): Promise<LiveReserveResult> {
  const { data, error } = await admin.rpc('gpt_live_reserve', {
    p_reservation_id: input.reservationId,
    p_company_id: input.companyId,
    p_user_id: input.userId,
    p_strategy_id: input.strategyId,
    p_reserved_seconds: SESSION_MAX_SECONDS,
    p_max_user_open: limits.maxConcurrentUser,
    p_max_company_open: limits.maxConcurrentCompany,
    p_monthly_seconds_user: limits.monthlySecondsUser,
    p_monthly_seconds_company: limits.monthlySecondsCompany,
  });
  if (error) {
    console.error('[gpt-live-quota] reserve failed', error.message);
    return { ok: false, reason: 'unavailable' };
  }
  if (data === 'ok') return { ok: true, reservationId: input.reservationId };
  if (data === 'concurrency_user' || data === 'concurrency_company' || data === 'quota_user' || data === 'quota_company') {
    return { ok: false, reason: data };
  }
  return { ok: false, reason: 'unavailable' };
}

/** 終了を記録する。枠の返金も同時接続の解放もしない。 */
export async function recordLiveSessionEnd(
  admin: SupabaseClient,
  input: { reservationId: string; userId: string },
): Promise<{ companyId: string | null }> {
  const { data, error } = await admin.rpc('gpt_live_close', {
    p_reservation_id: input.reservationId,
    p_user_id: input.userId,
  });
  if (error) {
    console.error('[gpt-live-quota] close failed', error.message);
    return { companyId: null };
  }
  return { companyId: typeof data === 'string' ? data : null };
}
