/** @jest-environment node */
import { POST } from './route';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { proposeMissingInputs } from '@/lib/autopilot/generate';
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: jest.fn(), requireMembership: jest.fn() }));
jest.mock('@/lib/autopilot/generate', () => ({ proposeMissingInputs: jest.fn() }));
const companyId = crypto.randomUUID(),
  strategyId = crypto.randomUUID();
const request = () =>
  new Request('https://example.org/', { method: 'POST', body: JSON.stringify({ companyId, strategyId, revision: 3 }) });
test('未認証・他社・管理職・一般社員は戦略を読めない', async () => {
  const from = jest.fn();
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ from });
  (getAuthUserIdFromBearer as jest.Mock).mockResolvedValueOnce(null).mockResolvedValue('user');
  expect((await POST(request())).status).toBe(401);
  for (const role of [null, 'manager', 'employee']) {
    (requireMembership as jest.Mock).mockResolvedValue(role ? { role } : null);
    expect((await POST(request())).status).toBe(403);
  }
  expect(from).not.toHaveBeenCalled();
});
test('会社・戦略の両方で絞り込み、更新済みなら提案を開始しない', async () => {
  const query = {
    eq: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { revision: 4 } }),
  };
  (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue('user');
  (requireMembership as jest.Mock).mockResolvedValue({ role: 'admin' });
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ from: () => query });
  expect((await POST(request())).status).toBe(409);
  expect(query.eq).toHaveBeenCalledWith('company_id', companyId);
  expect(query.eq).toHaveBeenCalledWith('id', strategyId);
  expect(proposeMissingInputs).not.toHaveBeenCalled();
});
