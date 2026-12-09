export {};
jest.mock('server-only', () => ({}));

const mockRows = jest.fn();
const mockSideband = jest.fn();
const mockSettle = jest.fn();

const chain: Record<string, jest.Mock> = {};
for (const name of ['select', 'neq', 'not', 'lt', 'gt', 'order', 'limit']) {
  chain[name] = jest.fn(() => chain);
}
(chain as unknown as { then: unknown }).then = (resolve: (v: unknown) => unknown) => resolve(mockRows());
const mockAdmin = { from: jest.fn(() => chain) };

jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
const mockNote = jest.fn();
const mockProvisional = jest.fn();
jest.mock('@/lib/server/gptLiveQuota', () => ({
  ...jest.requireActual('@/lib/server/gptLiveQuota'),
  settleLiveSession: (...args: unknown[]) => mockSettle(...args),
  noteLiveCloseRefused: (...args: unknown[]) => mockNote(...args),
  settleLiveSessionProvisional: (...args: unknown[]) => mockProvisional(...args),
}));
jest.mock('@/lib/server/gptLiveSideband', () => ({
  closeLiveSessionViaSideband: (...args: unknown[]) => mockSideband(...args),
}));
const mockAudit = jest.fn();
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: (...args: unknown[]) => mockAudit(...args),
}));

import { POST } from './route';

const SECRET = 'sweep-secret-for-test';
const originalKey = process.env.OPENAI_API_KEY;
const originalSecret = process.env.GPT_LIVE_SWEEP_SECRET;

function request(authorization?: string) {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  return new Request('http://localhost/api/live/sweep', { method: 'POST', headers });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.GPT_LIVE_SWEEP_SECRET = SECRET;
  mockRows.mockReturnValue({ data: [], error: null });
  mockSideband.mockResolvedValue({ closed: true, seconds: 120 });
  mockSettle.mockResolvedValue('settled');
});

afterAll(() => {
  process.env.OPENAI_API_KEY = originalKey;
  process.env.GPT_LIVE_SWEEP_SECRET = originalSecret;
});

describe('GPT-Live sweep endpoint', () => {
  it('rejects requests without the sweep secret', async () => {
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request('Bearer wrong-secret'))).status).toBe(401);
    expect((await POST(request(`Basic ${SECRET}`))).status).toBe(401);
    expect(mockAdmin.from).not.toHaveBeenCalled();
  });

  it('refuses to run when the sweep secret is not configured', async () => {
    delete process.env.GPT_LIVE_SWEEP_SECRET;
    expect((await POST(request(`Bearer ${SECRET}`))).status).toBe(401);
  });

  it('settles expired sessions with the OpenAI-confirmed seconds and only looks at unsettled reservations', async () => {
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r1', user_id: 'u1', live_session_id: 'sess_1', settlement: 'open' }],
      error: null,
    });
    const response = await POST(request(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ ok: true, checked: 1, settled: 1, provisional: 0, unconfirmed: 0 });
    expect(mockAdmin.from).toHaveBeenCalledWith('gpt_live_sessions');
    expect(chain.neq).toHaveBeenCalledWith('settlement', 'settled');
    expect(chain.lt).toHaveBeenCalledWith('expires_at', expect.any(String));
    expect(mockSideband).toHaveBeenCalledWith({ liveSessionId: 'sess_1', apiKey: 'test-key' });
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, { reservationId: 'r1', userId: 'u1', actualSeconds: 120 });
  });

  it('retries older unconfirmed reservations in a separate window, so they do not crowd out recent ones', async () => {
    await POST(request(`Bearer ${SECRET}`));
    expect(chain.lt).toHaveBeenCalledWith('created_at', expect.any(String));
    expect(chain.limit).toHaveBeenCalledWith(10);
    expect(chain.limit).toHaveBeenCalledWith(5);
  });

  it('records an audit entry the first time a reservation cannot be confirmed, and not on each retry', async () => {
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r3', company_id: 'c3', user_id: 'u3', live_session_id: 'sess_3', settlement: 'open' }],
      error: null,
    });
    mockNote.mockResolvedValueOnce({ count: 1, firstAt: new Date().toISOString() });
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'error' });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    await POST(request(`Bearer ${SECRET}`));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_RECONCILE_UNCONFIRMED', companyId: 'c3' }));
    mockAudit.mockClear();
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r3', company_id: 'c3', user_id: 'u3', live_session_id: 'sess_3', settlement: 'unconfirmed' }],
      error: null,
    });
    mockNote.mockResolvedValueOnce({ count: 2, firstAt: new Date().toISOString() });
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'error' });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    await POST(request(`Bearer ${SECRET}`));
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('settles provisionally only after repeated refusals spread over at least ten minutes, with the audit trail', async () => {
    const created = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r4', company_id: 'c4', user_id: 'u4', live_session_id: 'sess_4', settlement: 'unconfirmed', created_at: created, reserved_seconds: 1800, last_heartbeat_at: new Date(Date.now() - 50 * 60 * 1000).toISOString() }],
      error: null,
    });
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'error' });
    mockNote.mockResolvedValueOnce({ count: 3, firstAt: new Date(Date.now() - 12 * 60 * 1000).toISOString() });
    mockProvisional.mockResolvedValueOnce('settled_provisional');
    const response = await POST(request(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ ok: true, checked: 1, settled: 0, provisional: 1, unconfirmed: 0 });
    expect(mockProvisional).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ reservationId: 'r4', provisionalSeconds: 10 * 60 + 60 }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_PROVISIONAL_SETTLED', companyId: 'c4' }));
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('does not settle provisionally when the refusals are too few or too close together', async () => {
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r5', company_id: 'c5', user_id: 'u5', live_session_id: 'sess_5', settlement: 'open', created_at: new Date().toISOString(), reserved_seconds: 1800, last_heartbeat_at: null }],
      error: null,
    });
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'error' });
    mockNote.mockResolvedValueOnce({ count: 2, firstAt: new Date(Date.now() - 12 * 60 * 1000).toISOString() });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    await POST(request(`Bearer ${SECRET}`));
    expect(mockProvisional).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: null }));
  });

  it('keeps the full reservation when OpenAI cannot confirm the close', async () => {
    mockRows.mockReturnValueOnce({
      data: [{ reservation_id: 'r2', user_id: 'u2', live_session_id: 'sess_2', settlement: 'open' }],
      error: null,
    });
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'error' });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    const response = await POST(request(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ ok: true, checked: 1, settled: 0, provisional: 0, unconfirmed: 1 });
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: null }));
  });

  it('reports unavailable when the candidate lookup fails', async () => {
    mockRows.mockReturnValueOnce({ data: null, error: { message: 'x' } });
    expect((await POST(request(`Bearer ${SECRET}`))).status).toBe(503);
    expect(mockSideband).not.toHaveBeenCalled();
  });
});
