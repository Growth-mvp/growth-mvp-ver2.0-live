export {};
jest.mock('server-only', () => ({}));

const mockAuth = jest.fn();
const mockExtend = jest.fn();
const mockAdmin = { name: 'admin-client' };

jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuth(...args),
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => mockAdmin }));
jest.mock('@/lib/server/gptLiveQuota', () => ({
  extendLiveHeartbeat: (...args: unknown[]) => mockExtend(...args),
}));

import { POST } from './route';

const RESERVATION_ID = '11111111-1111-4111-8111-111111111111';

function request(body: unknown, authorization = 'Bearer token') {
  return new Request('http://localhost/api/live/session/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue('user-1');
  mockExtend.mockResolvedValue(true);
});

describe('GPT-Live heartbeat endpoint', () => {
  it('rejects requests without a verified user', async () => {
    mockAuth.mockResolvedValueOnce(null);
    expect((await POST(request({ reservationId: RESERVATION_ID }))).status).toBe(401);
    expect(mockExtend).not.toHaveBeenCalled();
  });

  it('rejects a malformed reservation id', async () => {
    expect((await POST(request({ reservationId: 'not-a-uuid' }))).status).toBe(400);
    expect(mockExtend).not.toHaveBeenCalled();
  });

  it('extends the caller\'s own open reservation', async () => {
    const response = await POST(request({ reservationId: RESERVATION_ID }));
    expect(response.status).toBe(200);
    expect(mockExtend).toHaveBeenCalledWith(mockAdmin, { reservationId: RESERVATION_ID, userId: 'user-1' });
  });

  it('answers 404 when there is no open reservation to extend (for example, it was already settled)', async () => {
    mockExtend.mockResolvedValueOnce(false);
    expect((await POST(request({ reservationId: RESERVATION_ID }))).status).toBe(404);
  });
});
