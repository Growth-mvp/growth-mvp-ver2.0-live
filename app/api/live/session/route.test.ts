export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockMembership = jest.fn();
const mockScope = jest.fn();
const mockFetch = jest.fn();
const mockReserve = jest.fn();
const mockBind = jest.fn();
const mockSideband = jest.fn();
const mockSettle = jest.fn();
const mockAudit = jest.fn();
const mockExtend = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertCompanyScopeByStrategyId: (...args: unknown[]) => mockScope(...args),
}));
const mockAdmin = { name: 'admin-client' };
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  ...jest.requireActual('@/lib/server/gptLiveQuota'),
  reserveLiveSession: (...args: unknown[]) => mockReserve(...args),
  bindLiveSession: (...args: unknown[]) => mockBind(...args),
  settleLiveSession: (...args: unknown[]) => mockSettle(...args),
  extendLiveHeartbeat: (...args: unknown[]) => mockExtend(...args),
}));
jest.mock('@/lib/server/gptLiveSideband', () => ({
  closeLiveSessionViaSideband: (...args: unknown[]) => mockSideband(...args),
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
  delete process.env.GPT_LIVE_DISABLED_COMPANY_IDS;
  delete process.env.GPT_LIVE_COMPANY_LIMITS;
  mockAuth.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId: 'company-1', role: 'admin' });
  mockScope.mockResolvedValue('company-1');
  mockReserve.mockImplementation(async (_admin: unknown, input: { reservationId: string }) => ({ ok: true, reservationId: input.reservationId, reservedSeconds: 1800 }));
  mockBind.mockResolvedValue(true);
  mockSideband.mockResolvedValue({ closed: true, seconds: 0 });
  mockSettle.mockResolvedValue('settled');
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

  it('reserves, calls OpenAI, binds the OpenAI session to the reservation, and returns only the SDP answer and reservation id', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'sess_live1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    const response = await POST(request({ ...validBody, history: [{ role: 'user', content: '相談' }] }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toEqual({ sdp: 'answer', reservationId: expect.any(String), maxSeconds: 1800 });
    expect(mockReserve).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({
      companyId: 'company-1',
      userId: 'user-1',
      strategyId: 'strategy-1',
      requestId: REQUEST_ID,
    }), expect.objectContaining({ maxConcurrentUser: 1, monthlySecondsUser: 18000 }));
    expect(mockFetch).toHaveBeenCalledWith('https://api.openai.com/v1/live/sessions', expect.objectContaining({
      headers: { Authorization: 'Bearer test-api-key', 'Content-Type': 'application/json' },
    }));
    expect(mockBind).toHaveBeenCalledWith(mockAdmin, { reservationId: payload.reservationId, userId: 'user-1', liveSessionId: 'sess_live1' });
    const sent = JSON.parse(String(mockFetch.mock.calls[0][1].body));
    expect(sent.session.audio.output.voice).toBe('shida');
    expect(sent.session.tools).toBeUndefined();
    expect(mockSideband).not.toHaveBeenCalled();
    expect(mockExtend).toHaveBeenCalledWith(mockAdmin, { reservationId: payload.reservationId, userId: 'user-1' });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_SESSION_START', companyId: 'company-1' }));
  });

  it('retries the bind once and succeeds without closing the OpenAI session', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'sess_live1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    mockBind.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const response = await POST(request(validBody));
    expect(response.status).toBe(200);
    expect(mockBind).toHaveBeenCalledTimes(2);
    expect(mockSideband).not.toHaveBeenCalled();
  });

  it('closes the OpenAI session and settles it with the confirmed usage when the bind keeps failing', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'sess_live1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    mockBind.mockResolvedValue(false);
    mockSideband.mockResolvedValueOnce({ closed: true, seconds: 42 });
    const response = await POST(request(validBody));
    expect(response.status).toBe(503);
    expect(mockSideband).toHaveBeenCalledWith({ liveSessionId: 'sess_live1', apiKey: 'test-api-key' });
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: 42 }));
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('leaves the reservation and records it for review when the close is not confirmed after a bind failure', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'sess_live1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    mockBind.mockResolvedValue(false);
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'timeout' });
    const response = await POST(request(validBody));
    expect(response.status).toBe(503);
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_START_UNCONFIRMED' }));
  });

  it('serves every company when the allowlist is the wildcard, but not an emergency-disabled one', async () => {
    process.env.GPT_LIVE_COMPANY_IDS = '*';
    process.env.GPT_LIVE_DISABLED_COMPANY_IDS = 'company-stopped';
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ session: { id: 'sess_w' }, transport: { sdp: 'answer' } }), { status: 201 }));
    mockMembership.mockResolvedValueOnce({ companyId: 'company-brand-new', role: 'member' });
    expect((await POST(request({ ...validBody, companyId: 'company-brand-new' }))).status).toBe(200);
    expect((await POST(request({ ...validBody, companyId: 'company-stopped' }))).status).toBe(403);
  });

  it('refuses the company when its limit override is invalid, without reserving usage', async () => {
    process.env.GPT_LIVE_COMPANY_LIMITS = '{broken';
    expect((await POST(request(validBody))).status).toBe(503);
    expect(mockReserve).not.toHaveBeenCalled();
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

  it('releases the reservation when OpenAI definitively rejects the request (4xx, no session created)', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'unknown_parameter' } }), { status: 400 }));
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: 0 }));
    expect(mockBind).not.toHaveBeenCalled();
  });

  it('keeps the reservation (no refund) when OpenAI fails on the server side (5xx)', async () => {
    mockFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const response = await POST(request(validBody));
    expect(response.status).toBe(502);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockBind).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_START_UNCONFIRMED' }));
  });
});
