export {};
jest.mock('server-only', () => ({}));

import { SESSION_MAX_SECONDS, readLiveLimits, recordLiveSessionEnd, reserveLiveSession } from './gptLiveQuota';

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const clientWith = (rpc: Rpc) => ({ rpc }) as unknown as Parameters<typeof reserveLiveSession>[0];

const INPUT = { companyId: 'c1', userId: 'u1', strategyId: 's1', requestId: 'q1', reservationId: 'r1' };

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
  it('passes the request id, fixed maximum length, and limits to the database function', async () => {
    const rpc = jest.fn<ReturnType<Rpc>, Parameters<Rpc>>(async () => ({ data: 'ok', error: null }));
    const result = await reserveLiveSession(clientWith(rpc), INPUT, readLiveLimits({}));
    expect(result).toEqual({ ok: true, reservationId: 'r1' });
    expect(rpc).toHaveBeenCalledWith('gpt_live_reserve', {
      p_reservation_id: 'r1',
      p_request_id: 'q1',
      p_company_id: 'c1',
      p_user_id: 'u1',
      p_strategy_id: 's1',
      p_reserved_seconds: SESSION_MAX_SECONDS,
      p_max_user_open: 1,
      p_max_company_open: 5,
      p_monthly_seconds_user: 3600,
      p_monthly_seconds_company: 36000,
    });
  });

  it.each(['concurrency_user', 'concurrency_company', 'quota_user', 'quota_company', 'duplicate', 'forbidden'])('returns the denial reason %s', async (reason) => {
    const rpc = async () => ({ data: reason, error: null });
    expect(await reserveLiveSession(clientWith(rpc), INPUT)).toEqual({ ok: false, reason });
  });

  it('fails closed when the database call errors', async () => {
    const rpc = async () => ({ data: null, error: { message: 'boom' } });
    expect(await reserveLiveSession(clientWith(rpc), INPUT)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('fails closed on an unexpected result', async () => {
    const rpc = async () => ({ data: 'something_else', error: null });
    expect(await reserveLiveSession(clientWith(rpc), INPUT)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('recordLiveSessionEnd', () => {
  it('returns the company of the matched reservation', async () => {
    const rpc = async () => ({ data: 'c1', error: null });
    expect(await recordLiveSessionEnd(clientWith(rpc), { reservationId: 'r1', userId: 'u1' })).toEqual({ companyId: 'c1' });
  });

  it('returns null when nothing matched or the call failed', async () => {
    expect(await recordLiveSessionEnd(clientWith(async () => ({ data: null, error: null })), { reservationId: 'r1', userId: 'u2' })).toEqual({ companyId: null });
    expect(await recordLiveSessionEnd(clientWith(async () => ({ data: null, error: { message: 'x' } })), { reservationId: 'r1', userId: 'u1' })).toEqual({ companyId: null });
  });
});
