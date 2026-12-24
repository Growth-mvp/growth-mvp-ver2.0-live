/* eslint-disable @typescript-eslint/no-explicit-any -- テストのモックとテストデータは型を緩くしている */
import { NextRequest } from 'next/server';

jest.mock('server-only', () => ({}));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(async () => 'user-1'),
  requireMembership: jest.fn(),
  assertMinRole: jest.fn(async () => undefined),
}));

function chainable(): any {
  const target: any = function () {};
  return new Proxy(target, {
    get: (_t, prop) =>
      prop === 'then' ? (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }) : chainable(),
    apply: () => chainable(),
  });
}
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => chainable() }));
jest.mock('@/lib/openai', () => ({
  openai: { chat: { completions: { create: jest.fn() } } },
}));

const COMPANY = '4ac0442c-7c0a-4eb2-9403-e390c2686b95';
let POST: (req: NextRequest) => Promise<Response>;
const { requireMembership } = jest.requireMock('@/lib/server/rbacGuard') as { requireMembership: jest.Mock };

beforeAll(() => {
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  POST = require('./route').POST;
});

function request(body: object) {
  return new NextRequest('http://localhost/api/generate-cascade', { method: 'POST', body: JSON.stringify(body) });
}

test.each(['manager', 'member'] as const)('AutoPilotの部門案は、%s では生成しない（403）', async (role) => {
  requireMembership.mockResolvedValue({ userId: 'user-1', companyId: COMPANY, role, departmentId: null });
  const response = await POST(request({ autoPilotDraft: true, companyId: COMPANY }));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'insufficient_role' });
});

test('AutoPilotの部門案は、会社を指定しなければ admin と判定できないため生成しない（403）', async () => {
  requireMembership.mockResolvedValue({ userId: 'user-1', companyId: COMPANY, role: 'admin', departmentId: null });
  const response = await POST(request({ autoPilotDraft: true }));
  expect(response.status).toBe(403);
});

test('AutoPilotの部門案は、指定した会社で admin なら権限の段階を通る', async () => {
  requireMembership.mockResolvedValue({ userId: 'user-1', companyId: COMPANY, role: 'admin', departmentId: null });
  const response = await POST(request({ autoPilotDraft: true, companyId: COMPANY })).catch(() => null);
  expect(requireMembership.mock.calls.some(([, userId, companyId]) => userId === 'user-1' && companyId === COMPANY)).toBe(true);
  expect(response?.status).not.toBe(403);
});

test('手動の部門案は、manager でも従来どおり権限の段階を通る（AutoPilotの判定は掛けない）', async () => {
  requireMembership.mockResolvedValue({ userId: 'user-1', companyId: COMPANY, role: 'manager', departmentId: null });
  const response = await POST(request({ departments: [] })).catch(() => null);
  expect(response?.status).not.toBe(403);
});
