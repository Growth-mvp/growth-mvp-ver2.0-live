export {};
jest.mock('server-only', () => ({}));

import { readLiveLimits, reserveLiveSession, settleLiveSession } from './gptLiveQuota';

type FakeRedisClient = Parameters<typeof reserveLiveSession>[1];

class FakeRedis {
  readonly zsets = new Map<string, Map<string, number>>();
  readonly values = new Map<string, unknown>();
  failNext = false;

  private maybeFail() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('redis down');
    }
  }
  async zremrangebyscore(key: string, min: number, max: number) {
    this.maybeFail();
    const set = this.zsets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const [member, score] of set) {
      if (score >= min && score <= max) { set.delete(member); removed += 1; }
    }
    return removed;
  }
  async zcard(key: string) {
    this.maybeFail();
    return this.zsets.get(key)?.size ?? 0;
  }
  async zadd(key: string, entry: { score: number; member: string }) {
    this.maybeFail();
    const set = this.zsets.get(key) ?? new Map<string, number>();
    set.set(entry.member, entry.score);
    this.zsets.set(key, set);
    return 1;
  }
  async zrem(key: string, member: string) {
    this.maybeFail();
    return this.zsets.get(key)?.delete(member) ? 1 : 0;
  }
  async incrby(key: string, amount: number) {
    this.maybeFail();
    const next = Number(this.values.get(key) ?? 0) + amount;
    this.values.set(key, next);
    return next;
  }
  async decrby(key: string, amount: number) {
    return this.incrby(key, -amount);
  }
  async expire() {
    return 1;
  }
  async get<T>(key: string) {
    this.maybeFail();
    return (this.values.get(key) ?? null) as T | null;
  }
  async del(key: string) {
    this.maybeFail();
    return this.values.delete(key) ? 1 : 0;
  }
  async set(key: string, value: unknown) {
    this.maybeFail();
    this.values.set(key, value);
    return 'OK';
  }
  usedSeconds(scope: 'user' | 'company', id: string, month: string) {
    return Number(this.values.get(`gptlive:used:${scope}:${id}:${month}`) ?? 0);
  }
}

const NOW = Date.UTC(2026, 11, 9, 3, 0, 0); // 2026-12-09 12:00 JST
const MONTH = '202612';
const LIMITS = { maxConcurrentUser: 1, maxConcurrentCompany: 2, monthlySecondsUser: 3600, monthlySecondsCompany: 7200 };
const asClient = (redis: FakeRedis) => redis as unknown as FakeRedisClient;

describe('readLiveLimits', () => {
  it('uses conservative defaults when no environment values are set', () => {
    expect(readLiveLimits({})).toEqual({
      maxConcurrentUser: 1,
      maxConcurrentCompany: 5,
      monthlySecondsUser: 60 * 60,
      monthlySecondsCompany: 600 * 60,
    });
  });

  it('reads positive integer overrides and ignores invalid values', () => {
    const limits = readLiveLimits({ GPT_LIVE_MAX_CONCURRENT_USER: '2', GPT_LIVE_MONTHLY_MINUTES_USER: 'abc', GPT_LIVE_MONTHLY_MINUTES_COMPANY: '0' });
    expect(limits.maxConcurrentUser).toBe(2);
    expect(limits.monthlySecondsUser).toBe(60 * 60);
    expect(limits.monthlySecondsCompany).toBe(600 * 60);
  });
});

describe('reserveLiveSession', () => {
  it('reserves the maximum session time and records the reservation', async () => {
    const redis = new FakeRedis();
    const result = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    expect(result).toEqual({ ok: true, reservationId: 'r1' });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(1800);
    expect(redis.usedSeconds('company', 'c1', MONTH)).toBe(1800);
  });

  it('denies a second session for the same user while one is open', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    const second = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r2', now: NOW + 1000 }, asClient(redis), LIMITS);
    expect(second).toEqual({ ok: false, reason: 'concurrency_user' });
  });

  it('denies when the company concurrency limit is reached', async () => {
    const redis = new FakeRedis();
    const limits = { ...LIMITS, maxConcurrentUser: 5 };
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), limits);
    await reserveLiveSession({ companyId: 'c1', userId: 'u2', reservationId: 'r2', now: NOW }, asClient(redis), limits);
    const third = await reserveLiveSession({ companyId: 'c1', userId: 'u3', reservationId: 'r3', now: NOW }, asClient(redis), limits);
    expect(third).toEqual({ ok: false, reason: 'concurrency_company' });
  });

  it('frees a concurrency slot once the reservation has expired', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    const later = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r2', now: NOW + 31 * 60 * 1000 }, asClient(redis), LIMITS);
    expect(later.ok).toBe(true);
  });

  it('denies a user over the monthly limit without leaking usage', async () => {
    const redis = new FakeRedis();
    const limits = { ...LIMITS, monthlySecondsUser: 1800, maxConcurrentUser: 5 };
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), limits);
    const denied = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r2', now: NOW }, asClient(redis), limits);
    expect(denied).toEqual({ ok: false, reason: 'quota_user' });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(1800);
  });

  it('rolls back the user counter when the company monthly limit is reached', async () => {
    const redis = new FakeRedis();
    const limits = { ...LIMITS, monthlySecondsCompany: 1800, maxConcurrentUser: 5, maxConcurrentCompany: 5 };
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), limits);
    const denied = await reserveLiveSession({ companyId: 'c1', userId: 'u2', reservationId: 'r2', now: NOW }, asClient(redis), limits);
    expect(denied).toEqual({ ok: false, reason: 'quota_company' });
    expect(redis.usedSeconds('user', 'u2', MONTH)).toBe(0);
  });

  it('fails closed when Redis is not configured', async () => {
    const result = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, null, LIMITS);
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('fails closed when Redis errors', async () => {
    const redis = new FakeRedis();
    redis.failNext = true;
    const result = await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('settleLiveSession', () => {
  it('refunds the unused time based on the server-measured elapsed time', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    const result = await settleLiveSession({ reservationId: 'r1', userId: 'u1', now: NOW + 10 * 60 * 1000 }, asClient(redis));
    expect(result).toEqual({ settled: true, companyId: 'c1', seconds: 600 });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(600);
    expect(redis.usedSeconds('company', 'c1', MONTH)).toBe(600);
  });

  it('caps the elapsed time at the maximum session length', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    const result = await settleLiveSession({ reservationId: 'r1', userId: 'u1', now: NOW + 3 * 60 * 60 * 1000 }, asClient(redis));
    expect(result).toEqual({ settled: true, companyId: 'c1', seconds: 1800 });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(1800);
  });

  it('settles a reservation only once', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    await settleLiveSession({ reservationId: 'r1', userId: 'u1', now: NOW + 60 * 1000 }, asClient(redis));
    const again = await settleLiveSession({ reservationId: 'r1', userId: 'u1', now: NOW + 60 * 1000 }, asClient(redis));
    expect(again).toEqual({ settled: false });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(60);
  });

  it('does not settle another user\'s reservation', async () => {
    const redis = new FakeRedis();
    await reserveLiveSession({ companyId: 'c1', userId: 'u1', reservationId: 'r1', now: NOW }, asClient(redis), LIMITS);
    const result = await settleLiveSession({ reservationId: 'r1', userId: 'u2', now: NOW + 60 * 1000 }, asClient(redis));
    expect(result).toEqual({ settled: false });
    expect(redis.usedSeconds('user', 'u1', MONTH)).toBe(1800);
  });

  it('reports not found when Redis is not configured', async () => {
    expect(await settleLiveSession({ reservationId: 'r1', userId: 'u1' }, null)).toEqual({ settled: false });
  });
});
