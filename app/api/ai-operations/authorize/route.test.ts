export {};
/* AI操作の承認API。認証・所属・操作ごとの役割・戦略の所属の判定を確認する（DB・監査は差し替え） */
jest.mock('server-only', () => ({}));

const mockGetUserId = jest.fn<Promise<string | null>, unknown[]>();
const mockRequireMembership = jest.fn<Promise<{ companyId: string; role: string } | null>, unknown[]>();
const mockAssertScope = jest.fn<Promise<string>, unknown[]>();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...a: unknown[]) => mockGetUserId(...a),
  requireMembership: (...a: unknown[]) => mockRequireMembership(...a),
  assertCompanyScopeByStrategyId: (...a: unknown[]) => mockAssertScope(...a),
  assertMinRole: async (membership: { role: string }, min: 'admin' | 'manager' | 'member') => {
    const w: Record<string, number> = { member: 1, manager: 2, admin: 3 };
    if ((w[membership.role] ?? 0) < (w[min] ?? 0)) throw new Error('forbidden');
  },
}));

const mockAudit = jest.fn<Promise<boolean>, unknown[]>(async () => true);
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: (...a: unknown[]) => mockAudit(...a),
}));

const mockAuthorizeKr = jest.fn<Promise<{ ok: true } | { ok: false; reason: string }>, unknown[]>(async () => ({ ok: true }));
jest.mock('@/lib/stage5/krActualAuthorize', () => ({
  authorizeKrActual: (...a: unknown[]) => mockAuthorizeKr(...a),
}));
const mockAuthorizeFinance = jest.fn<Promise<{ ok: true } | { ok: false; reason: string }>, unknown[]>(async () => ({ ok: true }));
jest.mock('@/lib/stage5/financeActualAuthorize', () => ({
  authorizeFinanceActual: (...a: unknown[]) => mockAuthorizeFinance(...a),
}));

const mockFrom = jest.fn();
const admin = { from: (table: string) => mockFrom(table) };
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => admin }));

import { POST } from './route';
import { actionKeysFor } from '@/lib/stage5/actionProgress';

const IDS = { companyId: 'c1', strategyId: 's1' };
const ACTION_KEY = actionKeysFor('2026-01-01T00:00:00.000Z', { plan: { section2: { actions: [{ order: 1, title: 'Action' }] } } })[0].key;

function request(body: unknown, token: string | null = 'token') {
  return new Request('http://localhost/api/ai-operations/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUserId.mockResolvedValue('u1');
  mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'admin' });
  mockAssertScope.mockResolvedValue('c1');
  mockFrom.mockImplementation((table: string) => {
    let columns = '';
    const query = {
      select: (value: string) => { columns = value; return query; },
      eq: () => query,
      maybeSingle: async () => {
        if (table === 'stage4_plan_documents') return { data: { status: 'DRAFT', start_info: { at: '2026-01-01T00:00:00.000Z' }, ai_draft: { plan: { section2: { actions: [{ order: 1, title: 'Action' }] } } } }, error: null };
        if (table === 'strategy_data' && columns === 'departments') return { data: { departments: [{ projects: [{ id: 'p1', executionProgress: { [ACTION_KEY]: { status: 'IN_PROGRESS', result: 'before' } } }] }] }, error: null };
        return { data: { revision: 7, csv_finance_data: { financePlanAssumptions: { companyId: 'c1', cashFlow: { baseScenario: { 2027: { revenueYen: -5_000_000, operatingIncomeYen: null } } } } } }, error: null };
      },
    };
    return query;
  });
});

describe('AI操作の承認API：認証と所属', () => {
  it('ログインしていなければ 401', async () => {
    mockGetUserId.mockResolvedValue(null);
    const res = await POST(request({ ...IDS, operation: 'stage2.ceoIntent' }));
    expect(res.status).toBe(401);
  });

  it('所属していない会社は 403（操作は記録しない）', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'other', role: 'admin' });
    const res = await POST(request({ ...IDS, operation: 'stage2.ceoIntent' }));
    expect(res.status).toBe(403);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('戦略が別の会社のものなら 403', async () => {
    mockAssertScope.mockRejectedValue(new Error('forbidden'));
    const res = await POST(request({ ...IDS, operation: 'stage1.revenue', year: 2025 }));
    expect(res.status).toBe(403);
  });

  it('形式が不正なら 400', async () => {
    const res = await POST(request({ ...IDS, operation: 'unknown.op' }));
    expect(res.status).toBe(400);
  });
});

describe('AI操作の承認API：操作ごとの役割', () => {
  it.each([
    ['member', 'stage2.ceoIntent', 403],
    ['manager', 'stage2.ceoIntent', 403],
    ['admin', 'stage2.ceoIntent', 200],
    ['member', 'stage1.revenue', 403],
    ['manager', 'stage1.revenue', 200],
    ['member', 'stage3.question', 403],
    ['manager', 'stage3.question', 200],
    ['member', 'stage3.mission', 403],
    ['manager', 'stage3.mission', 200],
    ['member', 'stage3.workField', 403],
    ['manager', 'stage3.workField', 200],
    ['member', 'stage3.keyIssueAdd', 403],
    ['manager', 'stage3.keyIssueAdd', 200],
    ['member', 'stage4.plan', 403],
    ['manager', 'stage4.plan', 200],
    ['member', 'stage4.adopt', 403],
    ['manager', 'stage4.adopt', 200],
    ['member', 'stage6.input', 403],
    ['manager', 'stage6.input', 200],
    ['member', 'stage5.progressComment', 403],
  ])('役割 %s が %s を承認すると %d', async (role, operation, status) => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role });
    const res = await POST(request({
      ...IDS, operation, year: 2025,
      ...(['stage3.mission', 'stage3.workField', 'stage3.keyIssueAdd'].includes(String(operation)) ? { expectedRevision: 7 } : {}),
      ...(operation === 'stage6.input' ? { stage6Field: 'targetYear', expectedBeforeValue: null, year: undefined } : {}),
    }));
    expect(res.status).toBe(status);
    if (status === 200) {
      expect(await res.json()).toEqual({ ok: true, revision: 7 });
      expect(mockAudit).toHaveBeenCalledTimes(1);
    } else {
      expect(mockAudit).not.toHaveBeenCalled();
    }
  });
});

describe('AI操作の承認API：STAGE6条件の再確認', () => {
  const scenario = { ...IDS, operation: 'stage6.input', stage6Field: 'scenarioRevenueYen', year: 2027, expectedBeforeValue: -5_000_000 };

  it('承認時に保存済みの年度別シナリオ値を確認する', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    expect((await POST(request(scenario))).status).toBe(200);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ stage6Field: 'scenarioRevenueYen', expectedBeforeValue: -5_000_000 }) }));
  });

  it('変更前の年度別シナリオ値が変わっていれば承認を拒否する', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    const res = await POST(request({ ...scenario, expectedBeforeValue: 0 }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'condition_changed' });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('AI操作の承認API：KPI実績の登録（STAGE5・担当者・開始・中止）', () => {
  const KR = { ...IDS, operation: 'stage5.kr', projectId: 'p1', asOf: '2027-03' };

  it.each(['member', 'manager', 'admin'])('役割 %s は、条件を満たすとき承認できる（担当者か管理職か）', async (role) => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role });
    mockAuthorizeKr.mockResolvedValue({ ok: true });
    const res = await POST(request(KR));
    expect(res.status).toBe(200);
    expect(mockAuthorizeKr).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: 'u1', role, projectId: 'p1', asOfYm: '2027-03' }));
  });

  it('条件で止めたときは、理由を付けて 403（保存はしない・監査に残さない）', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'member' });
    mockAuthorizeKr.mockResolvedValue({ ok: false, reason: 'not-assignee' });
    const res = await POST(request(KR));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', reason: 'not-assignee' });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('施策と対象年月がなければ 400（条件を確かめられないため）', async () => {
    const res = await POST(request({ ...IDS, operation: 'stage5.kr' }));
    expect(res.status).toBe(400);
  });
});

describe('AI操作の承認API：STAGE5進捗メモの編集', () => {
  const command = { ...IDS, operation: 'stage5.progressComment', projectId: 'p1', actionKey: ACTION_KEY, expectedBeforeComment: 'before' };

  it('実行開始済み計画にある実施事項と変更前コメントを再確認して承認する', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    const res = await POST(request(command));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revision: 7 });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ operation: 'stage5.progressComment' }) }));
  });

  it('変更前コメントが変わっていれば拒否し、監査に記録しない', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    const res = await POST(request({ ...command, expectedBeforeComment: 'stale' }));
    expect(res.status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('AI操作の承認API：経営課題の追加（STAGE1）', () => {
  it('管理職以上は、経営課題の承認を受け付ける（保存はしない・監査に残す）', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    const res = await POST(request({ ...IDS, operation: 'stage1.issue' }));
    expect(res.status).toBe(200);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'AI_OPERATION_APPROVED', metadata: { operation: 'stage1.issue' } }));
  });

  it('一般の利用者は、経営課題の承認を拒否する（403）', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'member' });
    const res = await POST(request({ ...IDS, operation: 'stage1.issue' }));
    expect(res.status).toBe(403);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('AI操作の承認API：STAGE5財務実績', () => {
  const finance = { ...IDS, operation: 'stage5.financeActual', projectId: 'p1', asOf: '2026-11', itemKey: 'EFFECT:COST_REDUCTION', expectedBeforeKey: 'before' };
  it('管理職は対象項目・年月・変更前値を確認して承認できる', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    const res = await POST(request(finance));
    expect(res.status).toBe(200);
    expect(mockAuthorizeFinance).toHaveBeenCalledWith(admin, expect.objectContaining({ projectId: 'p1', itemKey: 'EFFECT:COST_REDUCTION', ym: '2026-11', expectedBeforeKey: 'before' }));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: { operation: 'stage5.financeActual', projectId: 'p1', asOf: '2026-11', itemKey: 'EFFECT:COST_REDUCTION' },
    }));
  });
  it('一般社員には承認を許可しない', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'member' });
    expect((await POST(request(finance))).status).toBe(403);
    expect(mockAuthorizeFinance).not.toHaveBeenCalled();
  });
  it('対象の変更前値が変わっていれば拒否する', async () => {
    mockRequireMembership.mockResolvedValue({ companyId: 'c1', role: 'manager' });
    mockAuthorizeFinance.mockResolvedValue({ ok: false, reason: 'actual-changed' });
    const res = await POST(request(finance));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', reason: 'actual-changed' });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
