/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { logAuditEvent } from '@/lib/server/auditLog';
import { generateStrategy } from '@/lib/autopilot/generate';
import { currentMonthInJapan, makeSnapshot } from '@/lib/autopilot/snapshot';
import { POST } from './route';

jest.mock('@/lib/supabaseAdmin');
jest.mock('@/lib/server/rbacGuard');
jest.mock('@/lib/server/auditLog');
jest.mock('@/lib/autopilot/generate');

const companyId = '4ac0442c-7c0a-4eb2-9403-e390c2686b95';
const strategyId = 'a5df4cd2-cac4-49e6-b02e-0bca4e0a131d';
const userId = '8adf4cd2-cac4-49e6-b02e-0bca4e0a131c';
const row = {
  id: strategyId, company_id: companyId, company_name: '株式会社ジャーナル（架空）',
  industry: '運輸・物流', business_content: '新聞配達と宅配',
  finance_pl: [{ year: 2025, revenue: 160_000_000, operatingIncome: 1_500_000 }],
  departments: [{ name: '宅配', mission: '', projects: [] }],
};

function request(body: object) {
  return new NextRequest('http://localhost/api/autopilot', { method: 'POST', body: JSON.stringify(body) });
}

const originalFlag = process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
const eq = jest.fn();
const from = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  jest.mocked(getAuthUserIdFromBearer).mockResolvedValue(userId);
  jest.mocked(requireMembership).mockResolvedValue({ userId, companyId, role: 'manager', departmentId: null });
  const query = { eq, maybeSingle: jest.fn().mockResolvedValue({ data: row, error: null }) };
  eq.mockReturnValue(query);
  from.mockReturnValue({ select: jest.fn().mockReturnValue(query) });
  jest.mocked(getSupabaseAdmin).mockReturnValue({ from } as unknown as ReturnType<typeof getSupabaseAdmin>);
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
  else process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = originalFlag;
});

test('毎回所属を確認し、選択した戦略の登録済み財務だけを読む', async () => {
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(200);
  const { snapshot } = await response.json();
  expect(snapshot.actuals).toEqual([{ year: 2025, revenueMJPY: 160, operatingIncomeMJPY: 1.5 }]);
  expect(snapshot.indicators.operatingMarginPct).toBeCloseTo(0.9375);
  expect(snapshot.departments).toEqual([expect.objectContaining({ name: '宅配', basis: 'registered' })]);
  expect(eq.mock.calls).toEqual([['id', strategyId], ['company_id', companyId]]);
  expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ companyId, actorUserId: userId }));
  expect(generateStrategy).not.toHaveBeenCalled();
});

test('所属企業の権限が得られない場合は戦略を読み込まない', async () => {
  jest.mocked(requireMembership).mockResolvedValue(null);
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(403);
  expect(from).not.toHaveBeenCalled();
});

test('元データが変わった下書きは生成前に停止する', async () => {
  const response = await POST(request({
    step: 'stage2', companyId, strategyId, asOfMonth: currentMonthInJapan(), revision: '0'.repeat(64),
  }));
  expect(response.status).toBe(409);
  expect(generateStrategy).not.toHaveBeenCalled();
});

test('有効化していない環境では認証処理も開始しない', async () => {
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'false';
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(404);
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});

test('実績がない会社でも仮の全社担当範囲を用意し、財務実績を補わない', () => {
  const result = makeSnapshot({ ...row, departments: [], finance_pl: [] }, '2026-12');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Snapshot failed');
  expect(result.snapshot.actuals).toEqual([]);
  expect(result.snapshot.departments).toEqual([expect.objectContaining({ name: '全社', basis: 'proposed' })]);
  expect(result.snapshot.missing).toContain('損益の登録実績がありません。');
});
