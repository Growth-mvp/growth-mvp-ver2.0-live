export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockFind = jest.fn();
const mockSettle = jest.fn();
const mockSideband = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
}));
const mockAdmin = { name: 'admin-client' };
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  findLiveReservation: (...args: unknown[]) => mockFind(...args),
  settleLiveSession: (...args: unknown[]) => mockSettle(...args),
}));
jest.mock('@/lib/server/gptLiveSideband', () => ({
  closeLiveSessionViaSideband: (...args: unknown[]) => mockSideband(...args),
}));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: (...args: unknown[]) => mockAudit(...args),
}));

import { POST } from './route';

const RESERVATION_ID = '3f2c1b7e-8a4d-4c1e-9b6a-2d5e7f8a9b0c';
const originalKey = process.env.OPENAI_API_KEY;

function request(body: unknown) {
  return new Request('http://localhost/api/live/session/close', {
    method: 'POST',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const openRecord = { companyId: 'company-1', liveSessionId: 'sess_abc', settlement: 'open' };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-key';
  mockAuth.mockResolvedValue('user-1');
  mockFind.mockResolvedValue(openRecord);
  mockSideband.mockResolvedValue({ closed: true, seconds: 180 });
  mockSettle.mockResolvedValue('settled');
  mockAudit.mockResolvedValue(true);
});

afterAll(() => {
  process.env.OPENAI_API_KEY = originalKey;
});

describe('GPT-Live session close endpoint', () => {
  it('rejects requests without a valid session', async () => {
    mockAuth.mockResolvedValueOnce(null);
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(response.status).toBe(401);
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('rejects a reservation id that is not a UUID', async () => {
    const response = await POST(request({ reservationId: 'not-a-uuid' }));
    expect(response.status).toBe(400);
    expect(mockFind).not.toHaveBeenCalled();
  });

  it('closes the OpenAI session on the server and settles with the final usage', async () => {
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(await response.json()).toEqual({ ok: true, status: 'settled' });
    expect(mockFind).toHaveBeenCalledWith(mockAdmin, { reservationId: RESERVATION_ID, userId: 'user-1' });
    expect(mockSideband).toHaveBeenCalledWith({ liveSessionId: 'sess_abc', apiKey: 'test-key' });
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, { reservationId: RESERVATION_ID, userId: 'user-1', actualSeconds: 180 });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'GPT_LIVE_SESSION_END',
      companyId: 'company-1',
      metadata: { reservationId: RESERVATION_ID, seconds: 180, source: 'openai_session_closed' },
    }));
  });

  it('keeps the full reservation when OpenAI cannot confirm the close', async () => {
    mockSideband.mockResolvedValueOnce({ closed: false, reason: 'timeout' });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(await response.json()).toEqual({ ok: true, status: 'unconfirmed' });
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: null }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'GPT_LIVE_SESSION_UNCONFIRMED' }));
  });

  it('does not contact OpenAI when the session was never bound to the reservation', async () => {
    mockFind.mockResolvedValueOnce({ ...openRecord, liveSessionId: null });
    mockSettle.mockResolvedValueOnce('unconfirmed');
    await POST(request({ reservationId: RESERVATION_ID }));
    expect(mockSideband).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledWith(mockAdmin, expect.objectContaining({ actualSeconds: null }));
  });

  it('does not settle again when the reservation is already settled', async () => {
    mockFind.mockResolvedValueOnce({ ...openRecord, settlement: 'settled' });
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(await response.json()).toEqual({ ok: true, status: 'already_settled' });
    expect(mockSideband).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });

  it('reports not_found for another user\'s or an unknown reservation without touching OpenAI', async () => {
    mockFind.mockResolvedValueOnce(null);
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(await response.json()).toEqual({ ok: true, status: 'not_found' });
    expect(mockSideband).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
  });
});
