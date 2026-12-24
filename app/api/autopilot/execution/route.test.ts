/** @jest-environment node */
import { NextRequest } from 'next/server';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace } from '@/lib/server/stage3StrategyBook';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { POST } from './route';

jest.mock('@/lib/supabaseAdmin');
jest.mock('@/lib/server/stage3Adjustment');
jest.mock('@/lib/server/stage3StrategyBook');
jest.mock('@/lib/server/auditLog');

const companyId = '4ac0442c-7c0a-4eb2-9403-e390c2686b95';
const strategyId = 'a5df4cd2-cac4-49e6-b02e-0bca4e0a131d';
const originalFlag = process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;

function request(body: object) {
  return new NextRequest('http://localhost/api/autopilot/execution', { method: 'POST', body: JSON.stringify(body) });
}

const body = { companyId, strategyId, draftId: 'draft-abc123', candidateId: 'np-12345678' };

function accessAs(role: 'admin' | 'manager' | 'member') {
  jest.mocked(loadStrategyAccess).mockResolvedValue({
    ok: true,
    access: { userId: 'user-1', role, revision: 1, departments: [] } as never,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  jest.mocked(getSupabaseAdmin).mockReturnValue({} as ReturnType<typeof getSupabaseAdmin>);
  jest.mocked(loadWorkspace).mockResolvedValue({ ok: false, status: 500 } as never);
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
  else process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = originalFlag;
});

test('会社の管理者（admin）は、実行計画の作成処理に進める', async () => {
  accessAs('admin');
  const response = await POST(request(body));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: '部門戦略の作業版を確認できませんでした。' });
  expect(loadWorkspace).toHaveBeenCalled();
});

test.each(['manager', 'member'] as const)('%s は実行計画を作れず、作業版を読まない', async (role) => {
  accessAs(role);
  const response = await POST(request(body));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'AutoPilotの実行は、会社の管理者（admin）だけが行えます。' });
  expect(loadWorkspace).not.toHaveBeenCalled();
});
