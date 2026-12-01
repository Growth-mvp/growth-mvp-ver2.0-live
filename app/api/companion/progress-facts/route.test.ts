const mockAccess = jest.fn();
const mockLoadWorkspace = jest.fn();
const mockLoadRows = jest.fn();
const mockLoadRisk = jest.fn();

jest.mock('server-only', () => ({}));
jest.mock('@/lib/companion/companionRiskLoader', () => ({ loadRiskInputs: (...a: unknown[]) => mockLoadRisk(...a) }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({}) }));
jest.mock('@/lib/server/stage3Adjustment', () => ({ loadStrategyAccess: (...a: unknown[]) => mockAccess(...a) }));
jest.mock('@/lib/server/stage3StrategyBook', () => ({ loadWorkspace: (...a: unknown[]) => mockLoadWorkspace(...a) }));
jest.mock('@/lib/ceoChat/stage4PlanBlock', () => ({ loadStage4PlanRows: (...a: unknown[]) => mockLoadRows(...a) }));

import { GET } from './route';

const COMPANY = '00000000-0000-4000-8000-000000000001';
const STRATEGY = '00000000-0000-4000-8000-000000000002';

function req(query = `companyId=${COMPANY}&strategyId=${STRATEGY}`) {
  return new Request(`http://localhost/api/companion/progress-facts?${query}`);
}

function access(role: string) {
  return {
    ok: true,
    access: {
      role,
      departments: [{ id: 'd1', projects: [{ id: 'p1' }, { id: 'p2', lifecycle: { status: 'STOPPED' } }] }],
      stage2: { status: 'confirmed', companyStrategy: '戦略', pendingChanges: true },
    },
  };
}

describe('進行状態の読み取り（管理者だけに限定し、判定できない値は不明にする）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.NEXT_PUBLIC_CEO_COMPANION_DISABLED;
    mockAccess.mockResolvedValue(access('admin'));
    mockLoadWorkspace.mockResolvedValue({ ok: true, workspace: { version: 2, state: { status: 'draft' } } });
    mockLoadRows.mockResolvedValue([{ project_id: 'p1', started: true, adopted: true, start_info: { startedAt: 'x' } }]);
    mockLoadRisk.mockResolvedValue({ ok: false, status: 404, error: 'strategy not found' });
  });

  it('管理者には、STAGE2の確定・未反映の変更・STAGE3の作業・有効な施策ごとの進行を返す', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      stage2: 'confirmed',
      stage2Pending: true,
      stage3: 'in_progress',
      plans: { activeProjects: 1, notPlanned: 0, saved: 0, adopted: 0, started: 1 },
      execution: null,
    });
  });

  it('STAGE5・6の状態は、保存済みデータから計算した件数を返す（取得できなければ null）', async () => {
    const execution = { cashShortfalls: 0, targetGaps: 0, krMissed: 1, krUnregistered: 0, krAchieved: 0, stalledActions: 0, planGaps: 0 };
    mockLoadRisk.mockResolvedValue({ ok: true, inputs: { facts: [], coverage: [], highlights: {}, execution } });
    const body = await (await GET(req())).json();
    expect(body.execution).toEqual(execution);
    expect(mockLoadRisk).toHaveBeenCalledWith(expect.anything(), COMPANY, STRATEGY, expect.any(Date));
  });

  it.each(['manager', 'member'])('%s には、全社の進行状態を返さない（データも読まない）', async (role) => {
    mockAccess.mockResolvedValue(access(role));
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mockLoadWorkspace).not.toHaveBeenCalled();
    expect(mockLoadRows).not.toHaveBeenCalled();
  });

  it('STAGE3の作業版と計画書を読めなければ、その項目だけを不明にする', async () => {
    mockLoadWorkspace.mockResolvedValue({ ok: false, status: 503, error: 'workspace_unavailable' });
    mockLoadRows.mockResolvedValue(null);
    const body = await (await GET(req())).json();
    expect(body.stage3).toBe('unknown');
    expect(body.plans).toBeNull();
    expect(body.stage2).toBe('confirmed');
  });

  it('伴走の停止中は、データを読まずに止める', async () => {
    process.env.NEXT_PUBLIC_CEO_COMPANION_DISABLED = 'true';
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(mockAccess).not.toHaveBeenCalled();
  });

  it('会社・戦略の形式が不正なら、読まずに拒否する', async () => {
    const res = await GET(req('companyId=x&strategyId=y'));
    expect(res.status).toBe(400);
    expect(mockAccess).not.toHaveBeenCalled();
  });

  it('所属や戦略の確認に失敗したら、その結果を返す', async () => {
    mockAccess.mockResolvedValue({ ok: false, status: 403, error: 'forbidden' });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mockLoadWorkspace).not.toHaveBeenCalled();
  });
});
