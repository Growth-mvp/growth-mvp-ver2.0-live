export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockMembership = jest.fn();
const mockScope = jest.fn();
const mockFetch = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertCompanyScopeByStrategyId: (...args: unknown[]) => mockScope(...args),
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({}) }));

import { POST } from './route';

const originalFetch = global.fetch;

function request(body: unknown) {
  return new Request('http://localhost/api/live/session', {
    method: 'POST',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-api-key';
  process.env.GPT_LIVE_ENABLED = 'true';
  process.env.GPT_LIVE_COMPANY_IDS = 'company-1';
  mockAuth.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId: 'company-1', role: 'admin' });
  mockScope.mockResolvedValue('company-1');
  global.fetch = mockFetch;
});

afterAll(() => {
  global.fetch = originalFetch;
  delete process.env.GPT_LIVE_ENABLED;
  delete process.env.GPT_LIVE_COMPANY_IDS;
});

describe('GPT-Live session endpoint', () => {
  it('does not create a session when the company is outside the allowlist', async () => {
    const response = await POST(request({ companyId: 'other-company', strategyId: 'strategy-1', sdp: 'offer' }));
    expect(response.status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('requires authenticated company membership and strategy scope', async () => {
    mockMembership.mockResolvedValueOnce(null);
    const response = await POST(request({ companyId: 'company-1', strategyId: 'strategy-1', sdp: 'offer' }));
    expect(response.status).toBe(403);
    expect(mockScope).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('forwards the SDP offer using the server key and returns only the SDP answer', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ session: { id: 'live-1' }, transport: { sdp: 'answer' } }), { status: 201 }));
    const response = await POST(request({ companyId: 'company-1', strategyId: 'strategy-1', sdp: 'offer', history: [{ role: 'user', content: '相談' }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: 'live-1', sdp: 'answer' });
    expect(mockFetch).toHaveBeenCalledWith('https://api.openai.com/v1/live/sessions', expect.objectContaining({
      headers: { Authorization: 'Bearer test-api-key', 'Content-Type': 'application/json' },
    }));
  });
});
