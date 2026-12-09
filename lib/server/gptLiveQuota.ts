import 'server-only';
import { Redis } from '@upstash/redis';

const SESSION_MAX_SECONDS = 30 * 60;
const RECORD_TTL_SECONDS = SESSION_MAX_SECONDS + 5 * 60;
const MONTH_KEY_TTL_SECONDS = 62 * 24 * 60 * 60;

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

type LiveRecord = { companyId: string; userId: string; startedAt: number };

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

let cachedRedis: Redis | null = null;

export function getLiveRedis(): Redis | null {
  if (cachedRedis) return cachedRedis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  cachedRedis = new Redis({ url, token });
  return cachedRedis;
}

function monthKey(ms: number): string {
  const jst = new Date(ms + 9 * 60 * 60 * 1000);
  return `${jst.getUTCFullYear()}${String(jst.getUTCMonth() + 1).padStart(2, '0')}`;
}

const openKey = (scope: 'user' | 'company', id: string) => `gptlive:open:${scope}:${id}`;
const usedKey = (scope: 'user' | 'company', id: string, month: string) => `gptlive:used:${scope}:${id}:${month}`;
const recordKey = (reservationId: string) => `gptlive:rec:${reservationId}`;

type RedisLike = Pick<Redis, 'zremrangebyscore' | 'zcard' | 'zadd' | 'zrem' | 'incrby' | 'decrby' | 'expire' | 'get' | 'del' | 'set'>;

/** 開始時に最大利用時間を予約する。精算されない予約は最大時間ぶん計上したままになる（安全側）。 */
export async function reserveLiveSession(
  input: { companyId: string; userId: string; reservationId: string; now?: number },
  redis: RedisLike | null = getLiveRedis(),
  limits: LiveLimits = readLiveLimits(),
): Promise<LiveReserveResult> {
  if (!redis) return { ok: false, reason: 'unavailable' };
  const now = input.now ?? Date.now();
  const month = monthKey(now);
  const openUser = openKey('user', input.userId);
  const openCompany = openKey('company', input.companyId);
  const usedUser = usedKey('user', input.userId, month);
  const usedCompany = usedKey('company', input.companyId, month);
  try {
    await redis.zremrangebyscore(openUser, 0, now);
    await redis.zremrangebyscore(openCompany, 0, now);
    if ((await redis.zcard(openUser)) >= limits.maxConcurrentUser) return { ok: false, reason: 'concurrency_user' };
    if ((await redis.zcard(openCompany)) >= limits.maxConcurrentCompany) return { ok: false, reason: 'concurrency_company' };

    const userTotal = await redis.incrby(usedUser, SESSION_MAX_SECONDS);
    if (userTotal > limits.monthlySecondsUser) {
      await redis.decrby(usedUser, SESSION_MAX_SECONDS);
      return { ok: false, reason: 'quota_user' };
    }
    const companyTotal = await redis.incrby(usedCompany, SESSION_MAX_SECONDS);
    if (companyTotal > limits.monthlySecondsCompany) {
      await redis.decrby(usedCompany, SESSION_MAX_SECONDS);
      await redis.decrby(usedUser, SESSION_MAX_SECONDS);
      return { ok: false, reason: 'quota_company' };
    }
    await redis.expire(usedUser, MONTH_KEY_TTL_SECONDS);
    await redis.expire(usedCompany, MONTH_KEY_TTL_SECONDS);

    const expiresAt = now + SESSION_MAX_SECONDS * 1000;
    await redis.zadd(openUser, { score: expiresAt, member: input.reservationId });
    await redis.zadd(openCompany, { score: expiresAt, member: input.reservationId });
    const record: LiveRecord = { companyId: input.companyId, userId: input.userId, startedAt: now };
    await redis.set(recordKey(input.reservationId), JSON.stringify(record), { ex: RECORD_TTL_SECONDS });
    return { ok: true, reservationId: input.reservationId };
  } catch (error) {
    console.error('[gpt-live-quota] reserve failed', error instanceof Error ? error.message : 'unknown');
    return { ok: false, reason: 'unavailable' };
  }
}

export type LiveSettleResult = { settled: true; companyId: string; seconds: number } | { settled: false };

/** 予約を実時間で精算する。同じ予約は一度だけ精算され、他人の予約は触らない。 */
export async function settleLiveSession(
  input: { reservationId: string; userId: string; now?: number },
  redis: RedisLike | null = getLiveRedis(),
): Promise<LiveSettleResult> {
  if (!redis) return { settled: false };
  const now = input.now ?? Date.now();
  try {
    const key = recordKey(input.reservationId);
    const raw = await redis.get<string | LiveRecord>(key);
    if (!raw) return { settled: false };
    const record: LiveRecord = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (record.userId !== input.userId) return { settled: false };
    if ((await redis.del(key)) !== 1) return { settled: false };

    const seconds = Math.min(SESSION_MAX_SECONDS, Math.max(0, Math.floor((now - record.startedAt) / 1000)));
    const refund = SESSION_MAX_SECONDS - seconds;
    const month = monthKey(record.startedAt);
    if (refund > 0) {
      await redis.decrby(usedKey('user', record.userId, month), refund);
      await redis.decrby(usedKey('company', record.companyId, month), refund);
    }
    await redis.zrem(openKey('user', record.userId), input.reservationId);
    await redis.zrem(openKey('company', record.companyId), input.reservationId);
    return { settled: true, companyId: record.companyId, seconds };
  } catch (error) {
    console.error('[gpt-live-quota] settle failed', error instanceof Error ? error.message : 'unknown');
    return { settled: false };
  }
}
