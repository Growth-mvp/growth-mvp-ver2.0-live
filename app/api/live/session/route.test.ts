export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockMembership = jest.fn();
const mockScope = jest.fn();
const mockFetch = jest.fn();
const mockReserve = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertCompanyScopeByStrategyId: (...args: unknown[]) => mockScope(...args),
}));
const mockAdmin = { name: 'admin-client' };
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  reserveLiveSession: (...args: unknown[]) => mockReserve(...args),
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

const REQUEST_ID = '6f1c2b8e-3a4d-4c5e-8f9a-1b2c3d4e5f60';
const validBody = { companyId: 'company-1', strategyId: 'strategy-1', requestId: REQUEST_ID, sdp: 'offer' };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-api-key';
  process.env.GPT_LIVE_ENABLED = 'true';
  process.env.GPT_LIVE_COMPANY_IDS = 'company-1';
  mockAuth.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId: 'company-1', role: 'admin' });
  mockScope.mockResolvedValue('company-1');
  mockReserve.mockImplementation(async (_admin: unknown, input: { reservationId: string }) => ({ ok: true, reservationId: input.reservationId }));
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

  it('reserves before calling OpenAI and returns the reservation with the SDP answer', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'live-1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    const response = await POST(request({ ...validBody, history: [{ role: 'user', content: '相談' }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: 'live-1', sdp: 'answer', reservationId: expect.any(String) });
    expect(mockReserve).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({
      companyId: 'company-1',
      userId: 'user-1',
      strategyId: 'strategy-1',
      requestId: REQUEST_ID,
    }));
    expect(mockFetch).toHaveBeenCalledWith('https://api.openai.com/v1/live/sessions', expect.objectContaining({
      headers: { Authorization: 'Bearer test-api-key', 'Content-Type': 'application/json' },
    }));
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

  it('returns 409 for a repeated start request without calling OpenAI again', async () => {
    mockReserve.mockResolvedValueOnce({ ok: false, reason: 'duplicate' });
    const response = await POST(request(validBody));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'duplicate' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns 403 when the database rejects a company the user does not belong to', async () => {
    mockReserve.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    const response = await POST(request(validBody));
    expect(response.status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects a start request without a request id', async () => {
    const response = await POST(request({ ...validBody, requestId: undefined }));
    expect(response.status).toBe(400);
    expect(mockReserve).not.toHaveBeenCalled();
  });

  it('keeps the reservation (no refund) when OpenAI rejects the session', async () => {
    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
