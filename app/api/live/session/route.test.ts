export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockMembership = jest.fn();
const mockScope = jest.fn();
const mockFetch = jest.fn();
const mockReserve = jest.fn();
const mockSettle = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertCompanyScopeByStrategyId: (...args: unknown[]) => mockScope(...args),
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({}) }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  getLiveRedis: () => ({}),
  reserveLiveSession: (...args: unknown[]) => mockReserve(...args),
  settleLiveSession: (...args: unknown[]) => mockSettle(...args),
}));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: (...args: unknown[]) => mockAudit(...args),
}));

import { POST } from './route';

const originalFetch = global.fetch;

function request(body: unknown) {
  return new Request('http://localhost/api/live/session', {
    method: 'POST',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const validBody = { companyId: 'company-1', strategyId: 'strategy-1', sdp: 'offer' };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-api-key';
  process.env.GPT_LIVE_ENABLED = 'true';
  process.env.GPT_LIVE_COMPANY_IDS = 'company-1';
  mockAuth.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId: 'company-1', role: 'admin' });
  mockScope.mockResolvedValue('company-1');
  mockReserve.mockImplementation(async (input: { reservationId: string }) => ({ ok: true, reservationId: input.reservationId }));
  mockSettle.mockResolvedValue({ settled: false });
  mockAudit.mockResolvedValue(true);
  global.fetch = mockFetch;
});

afterAll(() => {
  global.fetch = originalFetch;
  delete process.env.GPT_LIVE_ENABLED;
  delete process.env.GPT_LIVE_COMPANY_IDS;
});

describe('GPT-Live session endpoint', () => {
  it('does not create a session when the company is outside the allowlist', async () => {
    const response = await POST(request({ ...validBody, companyId: 'other-company' }));
    expect(response.status).toBe(403);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('requires authenticated company membership and strategy scope', async () => {
    mockMembership.mockResolvedValueOnce(null);
    const response = await POST(request(validBody));
    expect(response.status).toBe(403);
    expect(mockScope).not.toHaveBeenCalled();
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('reserves quota before calling OpenAI and returns the reservation with the SDP answer', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'live-1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    const response = await POST(request({ ...validBody, history: [{ role: 'user', content: '相談' }] }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toEqual({ sessionId: 'live-1', sdp: 'answer', reservationId: expect.any(String) });
    expect(mockReserve).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }), expect.anything());
    expect(mockFetch).toHaveBeenCalledWith('https://api.openai.com/v1/live/sessions', expect.objectContaining({
      headers: { Authorization: 'Bearer test-api-key', 'Content-Type': 'application/json' },
    }));
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_SESSION_START', companyId: 'company-1' }));
  });

  it('returns 429 with the denial reason and does not call OpenAI when over the limit', async () => {
    mockReserve.mockResolvedValueOnce({ ok: false, reason: 'quota_user' });
    const response = await POST(request(validBody));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'quota_user' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns 503 when usage tracking is unavailable and does not call OpenAI', async () => {
    mockReserve.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    const response = await POST(request(validBody));
    expect(response.status).toBe(503);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('releases the reservation when OpenAI rejects the session', async () => {
    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(mockSettle).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }));
  });

  it('releases the reservation when the request to OpenAI throws', async () => {
    mockFetch.mockRejectedValueOnce(new Error('network down'));
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(mockSettle).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }));
  });
});
