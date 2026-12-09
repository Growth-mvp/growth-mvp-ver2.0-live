export {};
jest.mock('server-only', () => ({}));

import {
  SESSION_MAX_SECONDS,
  bindLiveSession,
  extendLiveHeartbeat,
  findLiveReservation,
  readLiveLimits,
  reserveLiveSession,
  settleLiveSession,
} from './gptLiveQuota';

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const clientWith = (rpc: Rpc, reservedSeconds: number | null = SESSION_MAX_SECONDS) => ({
  rpc,
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: reservedSeconds === null ? null : { reserved_seconds: reservedSeconds }, error: null }),
      }),
    }),
  }),
}) as unknown as Parameters<typeof reserveLiveSession>[0];

const INPUT = { companyId: 'c1', userId: 'u1', strategyId: 's1', requestId: 'q1', reservationId: 'r1' };

describe('readLiveLimits', () => {
  it('uses provisional defaults when no environment values are set', () => {
    expect(readLiveLimits({})).toEqual({
      maxConcurrentUser: 1,
      maxConcurrentCompany: 5,
      monthlySecondsUser: 300 * 60,
      monthlySecondsCompany: 3000 * 60,
    });
  });

  it('reads positive integer overrides and ignores invalid values', () => {
    const limits = readLiveLimits({ GPT_LIVE_MAX_CONCURRENT_USER: '2', GPT_LIVE_MONTHLY_MINUTES_USER: 'abc', GPT_LIVE_MONTHLY_MINUTES_COMPANY: '0' });
    expect(limits.maxConcurrentUser).toBe(2);
    expect(limits.monthlySecondsUser).toBe(300 * 60);
    expect(limits.monthlySecondsCompany).toBe(3000 * 60);
  });
});

describe('extendLiveHeartbeat', () => {
  const updateClient = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const name of ['update', 'eq']) chain[name] = jest.fn(() => chain);
    chain.select = jest.fn(async () => ({ data: rows, error: null }));
    return { chain, admin: { from: jest.fn(() => chain) } as unknown as Parameters<typeof extendLiveHeartbeat>[0] };
  };

  it('moves the deadline of the caller\'s own open reservation only', async () => {
    const { chain, admin } = updateClient([{ reservation_id: 'r1' }]);
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(true);
    expect(chain.update).toHaveBeenCalledWith({ expires_at: expect.any(String) });
    expect(chain.eq).toHaveBeenCalledWith('reservation_id', 'r1');
    expect(chain.eq).toHaveBeenCalledWith('user_id', 'u1');
    expect(chain.eq).toHaveBeenCalledWith('settlement', 'open');
  });

  it('reports false when no open reservation matched, so settled rows are never reopened', async () => {
    const { admin } = updateClient([]);
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(false);
  });
});

describe('reserveLiveSession', () => {
  it('passes the request id, fixed maximum length, and limits to the database function', async () => {
    const rpc = jest.fn<ReturnType<Rpc>, Parameters<Rpc>>(async () => ({ data: 'ok', error: null }));
    const result = await reserveLiveSession(clientWith(rpc), INPUT, readLiveLimits({}));
    expect(result).toEqual({ ok: true, reservationId: 'r1', reservedSeconds: SESSION_MAX_SECONDS });
    expect(rpc).toHaveBeenCalledWith('gpt_live_reserve', {
      p_reservation_id: 'r1',
      p_request_id: 'q1',
      p_company_id: 'c1',
      p_user_id: 'u1',
      p_strategy_id: 's1',
      p_reserved_seconds: SESSION_MAX_SECONDS,
      p_max_user_open: 1,
      p_max_company_open: 5,
      p_monthly_seconds_user: 18000,
      p_monthly_seconds_company: 180000,
    });
  });

  it('returns the reserved seconds the database actually granted, which can be less than the maximum', async () => {
    const rpc = async () => ({ data: 'ok', error: null });
    expect(await reserveLiveSession(clientWith(rpc, 900), INPUT, readLiveLimits({}))).toEqual({ ok: true, reservationId: 'r1', reservedSeconds: 900 });
  });

  it('denies when the reserved seconds cannot be read back, instead of guessing', async () => {
    const rpc = async () => ({ data: 'ok', error: null });
    expect(await reserveLiveSession(clientWith(rpc, null), INPUT)).toEqual({ ok: false, reason: 'unavailable' });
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

describe('bindLiveSession and settleLiveSession', () => {
  it('binds the OpenAI session id through the database function', async () => {
    const rpc = jest.fn<ReturnType<Rpc>, Parameters<Rpc>>(async () => ({ data: true, error: null }));
    expect(await bindLiveSession(clientWith(rpc), { reservationId: 'r1', userId: 'u1', liveSessionId: 'sess_1' })).toBe(true);
    expect(rpc).toHaveBeenCalledWith('gpt_live_bind_session', { p_reservation_id: 'r1', p_user_id: 'u1', p_live_session_id: 'sess_1' });
  });

  it('reports a failed bind as false', async () => {
    expect(await bindLiveSession(clientWith(async () => ({ data: false, error: null })), { reservationId: 'r1', userId: 'u1', liveSessionId: 'x' })).toBe(false);
    expect(await bindLiveSession(clientWith(async () => ({ data: null, error: { message: 'x' } })), { reservationId: 'r1', userId: 'u1', liveSessionId: 'x' })).toBe(false);
  });

  it('passes the OpenAI final usage (or null when unconfirmed) to the settlement function', async () => {
    const rpc = jest.fn<ReturnType<Rpc>, Parameters<Rpc>>(async () => ({ data: 'settled', error: null }));
    expect(await settleLiveSession(clientWith(rpc), { reservationId: 'r1', userId: 'u1', actualSeconds: 180 })).toBe('settled');
    expect(rpc).toHaveBeenLastCalledWith('gpt_live_settle', { p_reservation_id: 'r1', p_user_id: 'u1', p_actual_seconds: 180 });
    await settleLiveSession(clientWith(rpc), { reservationId: 'r1', userId: 'u1', actualSeconds: null });
    expect(rpc).toHaveBeenLastCalledWith('gpt_live_settle', { p_reservation_id: 'r1', p_user_id: 'u1', p_actual_seconds: null });
  });

  it('reports an error from settlement as error', async () => {
    expect(await settleLiveSession(clientWith(async () => ({ data: null, error: { message: 'x' } })), { reservationId: 'r1', userId: 'u1', actualSeconds: 1 })).toBe('error');
  });
});

describe('findLiveReservation', () => {
  type Query = { select: () => Query; eq: (column: string, value: string) => Query; maybeSingle: () => Promise<{ data: unknown; error: { message: string } | null }> };

  function adminWith(result: { data: unknown; error: { message: string } | null }) {
    const filters: Array<[string, string]> = [];
    const query: Query = {
      select: () => query,
      eq: (column, value) => { filters.push([column, value]); return query; },
      maybeSingle: async () => result,
    };
    const admin = { from: jest.fn(() => query) };
    return { admin: admin as unknown as Parameters<typeof findLiveReservation>[0], filters, from: admin.from };
  }

  it('reads only the reservation owned by the given user', async () => {
    const { admin, filters, from } = adminWith({ data: { company_id: 'c1', live_session_id: 'sess_1', settlement: 'open' }, error: null });
    const record = await findLiveReservation(admin, { reservationId: 'r1', userId: 'u1' });
    expect(from).toHaveBeenCalledWith('gpt_live_sessions');
    expect(filters).toEqual([['reservation_id', 'r1'], ['user_id', 'u1']]);
    expect(record).toEqual({ companyId: 'c1', liveSessionId: 'sess_1', settlement: 'open' });
  });

  it('returns null when no reservation matches or the lookup fails', async () => {
    expect(await findLiveReservation(adminWith({ data: null, error: null }).admin, { reservationId: 'r1', userId: 'u2' })).toBeNull();
    expect(await findLiveReservation(adminWith({ data: null, error: { message: 'x' } }).admin, { reservationId: 'r1', userId: 'u1' })).toBeNull();
  });
});
