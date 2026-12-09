export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockRecordEnd = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
}));
const mockAdmin = { name: 'admin-client' };
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  recordLiveSessionEnd: (...args: unknown[]) => mockRecordEnd(...args),
}));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: (...args: unknown[]) => mockAudit(...args),
}));

import { POST } from './route';

const RESERVATION_ID = '3f2c1b7e-8a4d-4c1e-9b6a-2d5e7f8a9b0c';

function request(body: unknown) {
  return new Request('http://localhost/api/live/session/close', {
    method: 'POST',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue('user-1');
  mockRecordEnd.mockResolvedValue({ companyId: 'company-1' });
  mockAudit.mockResolvedValue(true);
});

describe('GPT-Live session close endpoint', () => {
  it('rejects requests without a valid session', async () => {
    mockAuth.mockResolvedValueOnce(null);
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(response.status).toBe(401);
    expect(mockRecordEnd).not.toHaveBeenCalled();
  });

  it('rejects a reservation id that is not a UUID', async () => {
    const response = await POST(request({ reservationId: 'not-a-uuid' }));
    expect(response.status).toBe(400);
    expect(mockRecordEnd).not.toHaveBeenCalled();
  });

  it('records the end for the authenticated user and audits it', async () => {
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, recorded: true });
    expect(mockRecordEnd).toHaveBeenCalledWith(mockAdmin, { reservationId: RESERVATION_ID, userId: 'user-1' });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'GPT_LIVE_SESSION_END',
      companyId: 'company-1',
      metadata: { reservationId: RESERVATION_ID },
    }));
  });

  it('answers ok without auditing when no reservation of this user matches', async () => {
    mockRecordEnd.mockResolvedValueOnce({ companyId: null });
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(await response.json()).toEqual({ ok: true, recorded: false });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
