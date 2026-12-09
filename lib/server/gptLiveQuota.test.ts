export {};
jest.mock('server-only', () => ({}));

import {
  SESSION_MAX_SECONDS,
  bindLiveSession,
  extendLiveHeartbeat,
  findLiveReservation,
  noteLiveCloseRefused,
  lastKnownLiveAt,
  provisionalLiveSeconds,
  readLiveLimits,
  reserveLiveSession,
  settleLiveSession,
  settleLiveSessionProvisional,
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

describe('extendLiveHeartbeat', () => {
  const clientFor = (row: { created_at: string; reserved_seconds: number } | null, updated: unknown[] = [{ reservation_id: 'r1' }]) => {
    const read: Record<string, unknown> = {};
    for (const name of ['select', 'eq']) read[name] = jest.fn(() => read);
    read.maybeSingle = jest.fn(async () => ({ data: row, error: null }));
    const write: Record<string, unknown> = {};
    for (const name of ['update', 'eq']) write[name] = jest.fn(() => write);
    write.select = jest.fn(async () => ({ data: updated, error: null }));
    const from = jest.fn().mockReturnValueOnce(read).mockReturnValue(write);
    return { read, write, admin: { from } as unknown as Parameters<typeof extendLiveHeartbeat>[0] };
  };
  const secondsFromNow = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / 1000;

  it('moves the deadline three minutes ahead for the caller own open reservation', async () => {
    const { write, read, admin } = clientFor({ created_at: new Date().toISOString(), reserved_seconds: 1800 });
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(true);
    expect(read.eq).toHaveBeenCalledWith('user_id', 'u1');
    expect(read.eq).toHaveBeenCalledWith('settlement', 'open');
    expect(write.eq).toHaveBeenCalledWith('user_id', 'u1');
    const update = (write.update as jest.Mock).mock.calls[0][0] as { expires_at: string };
    expect(secondsFromNow(update.expires_at)).toBeGreaterThan(170);
    expect(secondsFromNow(update.expires_at)).toBeLessThanOrEqual(180);
  });

  it('never moves the deadline past the granted maximum (created time plus reserved seconds)', async () => {
    const createdAgo = new Date(Date.now() - (1800 - 60) * 1000).toISOString();
    const { write, admin } = clientFor({ created_at: createdAgo, reserved_seconds: 1800 });
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(true);
    const update = (write.update as jest.Mock).mock.calls[0][0] as { expires_at: string };
    expect(secondsFromNow(update.expires_at)).toBeGreaterThan(55);
    expect(secondsFromNow(update.expires_at)).toBeLessThanOrEqual(60);
  });

  it('does not extend a reservation that has reached its granted maximum, so the recovery job closes it', async () => {
    const { write, admin } = clientFor({ created_at: new Date(Date.now() - 1801 * 1000).toISOString(), reserved_seconds: 1800 });
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(false);
    expect(write.update).not.toHaveBeenCalled();
  });

  it('reports false when no open reservation of the caller matched, so settled rows are never reopened', async () => {
    const { write, admin } = clientFor(null);
    expect(await extendLiveHeartbeat(admin, { reservationId: 'r1', userId: 'u1' })).toBe(false);
    expect(write.update).not.toHaveBeenCalled();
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
      p_monthly_seconds_user: 3600,
      p_monthly_seconds_company: 36000,
      p_allow_partial: true,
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

describe('provisionalLiveSeconds（OpenAI の利用量を取得できない予約の保守的な秒数）', () => {
  const created = new Date(Date.UTC(2026, 11, 9, 3, 0, 0)).toISOString();
  it('counts from the start to the last heartbeat, plus one heartbeat interval of grace', () => {
    const last = new Date(Date.UTC(2026, 11, 9, 3, 5, 0)).toISOString();
    expect(provisionalLiveSeconds({ createdAt: created, lastKnownAt: last, reservedSeconds: 1800 })).toBe(5 * 60 + 60);
  });
  it('uses the full reservation when no heartbeat was recorded, so nothing is under-counted', () => {
    expect(provisionalLiveSeconds({ createdAt: created, lastKnownAt: null, reservedSeconds: 1800 })).toBe(1800);
  });
  it('never exceeds the reservation', () => {
    const last = new Date(Date.UTC(2026, 11, 9, 3, 40, 0)).toISOString();
    expect(provisionalLiveSeconds({ createdAt: created, lastKnownAt: last, reservedSeconds: 1800 })).toBe(1800);
  });
});

describe('lastKnownLiveAt（端末の最終確認時刻の推定）', () => {
  const created = new Date(Date.UTC(2026, 11, 9, 3, 0, 0)).toISOString();
  it('uses the recorded heartbeat time when there is one', () => {
    const hb = new Date(Date.UTC(2026, 11, 9, 3, 2, 0)).toISOString();
    expect(lastKnownLiveAt({ createdAt: created, expiresAt: null, reservedSeconds: 1800, lastHeartbeatAt: hb })).toBe(hb);
  });
  it('treats an expiry that is still created plus the reservation as never extended (unknown)', () => {
    const expires = new Date(Date.parse(created) + 1800 * 1000).toISOString();
    expect(lastKnownLiveAt({ createdAt: created, expiresAt: expires, reservedSeconds: 1800, lastHeartbeatAt: null })).toBeNull();
  });
  it('derives the last check from an extended expiry: three minutes before it', () => {
    const expires = new Date(Date.UTC(2026, 11, 9, 3, 3, 0)).toISOString();
    expect(lastKnownLiveAt({ createdAt: created, expiresAt: expires, reservedSeconds: 1800, lastHeartbeatAt: null })).toBe(new Date(Date.UTC(2026, 11, 9, 3, 0, 0)).toISOString());
  });
});

describe('refusal note and provisional settlement', () => {
  it('counts refusals and keeps the first refusal time', async () => {
    const first = new Date(Date.UTC(2026, 11, 9, 4, 0, 0)).toISOString();
    const chain: Record<string, unknown> = {};
    chain.select = jest.fn(() => chain);
    chain.eq = jest.fn(() => chain);
    chain.in = jest.fn(() => chain);
    chain.maybeSingle = jest.fn(async () => ({ data: { close_refused_count: 1, close_refused_first_at: first }, error: null }));
    chain.update = jest.fn(() => chain);
    const admin = { from: jest.fn(() => chain) } as unknown as Parameters<typeof noteLiveCloseRefused>[0];
    expect(await noteLiveCloseRefused(admin, 'r1')).toEqual({ count: 2, firstAt: first });
    expect(chain.update).toHaveBeenCalledWith({ close_refused_count: 2, close_refused_first_at: first });
    expect(chain.in).toHaveBeenCalledWith('settlement', ['open', 'unconfirmed']);
  });

  it('calls the provisional settlement function and reports its result', async () => {
    const rpc = jest.fn<ReturnType<Rpc>, Parameters<Rpc>>(async () => ({ data: 'settled_provisional', error: null }));
    expect(await settleLiveSessionProvisional(clientWith(rpc), { reservationId: 'r1', userId: 'u1', provisionalSeconds: 300 })).toBe('settled_provisional');
    expect(rpc).toHaveBeenCalledWith('gpt_live_settle_provisional', { p_reservation_id: 'r1', p_user_id: 'u1', p_provisional_seconds: 300 });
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
