/* eslint-disable @typescript-eslint/no-explicit-any -- DB・OpenAI モックの型は意図的に緩く定義している */
jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  ...jest.requireActual('@/lib/server/rbacGuard'),
  getAuthUserIdFromBearer: jest.fn(),
  requireMembership: jest.fn(),
  assertMinRole: jest.fn(),
}));
jest.mock('@/lib/openai', () => ({
  openai: { chat: { completions: { create: jest.fn() } } },
}));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: jest.fn(async () => undefined),
  extractAuditMetadata: jest.fn(() => ({})),
}));

import { NextRequest } from 'next/server';
import { POST } from './route';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';

const USER = '99999999-9999-4999-8999-999999999999';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const STRATEGY_ID = '33333333-3333-4333-8333-333333333333';

function setupAdmin() {
  const admin: any = {};
  admin.from = (table: string) => {
    if (table !== 'strategy_data') throw new Error(`unexpected table ${table}`);
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: { company_id: COMPANY }, error: null }),
    };
    return builder;
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValue(admin);
}

function req(body: unknown) {
  return new NextRequest('http://localhost/api/stage2/generate-final', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-key';
  setupAdmin();
  (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(USER);
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'admin', departmentId: null });
});

test.each(['manager', 'member'] as const)('AutoPilotの最終案は、%s では生成も保存もされない（403）', async (role) => {
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role, departmentId: null });
  const response = await POST(req({ strategyDataId: STRATEGY_ID, autoPilot: true }));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'insufficient_role' });
});

test('AutoPilotの最終案は、会社の admin なら権限の段階を通る', async () => {
  const response = await POST(req({ strategyDataId: STRATEGY_ID, autoPilot: true })).catch(() => null);
  expect(requireMembership).toHaveBeenCalledWith(expect.anything(), USER, COMPANY);
  expect(response?.status).not.toBe(403);
});

test('手動の最終案は、manager でも従来どおり権限の段階を通る（AutoPilotの判定は掛けない）', async () => {
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'manager', departmentId: null });
  const response = await POST(req({ strategyDataId: STRATEGY_ID })).catch(() => null);
  expect(response?.status).not.toBe(403);
});
