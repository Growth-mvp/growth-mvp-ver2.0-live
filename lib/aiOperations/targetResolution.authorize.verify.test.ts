/* 検証（シナリオ6・7）：承認の API（/api/ai-operations/authorize）が、対象の案件と権限を、サーバーで確かめるかを見る。
 * Supabase は差し替えの偽物。実際の DB・OpenAI には接続しない。 */
export {};
let mockRole: string = 'member';

jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: async () => 'user-1',
  requireMembership: async () => ({ companyId: 'company-1', role: mockRole }),
  assertMinRole: async (membership: { role: string }, minRole: string) => {
    const weight: Record<string, number> = { member: 1, manager: 2, admin: 3 };
    if ((weight[membership.role] ?? 0) < (weight[minRole] ?? 0)) throw new Error('forbidden');
  },
  assertCompanyScopeByStrategyId: async () => 'company-1',
}));

// 戦略：案件 own-1 は user-1 の担当、view-1 は user-9 の担当。実施開始済み（start_info あり）
jest.mock('@/lib/supabaseAdmin', () => {
  const rows: Record<string, Record<string, unknown>> = {
    strategy_data: {
      revision: 7,
      company_id: 'company-1',
      departments: [
        {
          name: '営業部',
          projects: [
            { id: 'own-1', title: '新規商談の創出', ownerUserId: 'user-1', okrsV2: [{ id: 'kr-1', label: '商談数', unit: '件' }] },
            { id: 'view-1', title: '歩留まり改善', ownerUserId: 'user-9', okrsV2: [{ id: 'kr-2', label: '歩留まり', unit: '%' }] },
          ],
        },
      ],
    },
    stage4_plan_documents: { status: 'DRAFT', start_info: { at: '2027-01-01T00:00:00Z' }, ai_draft: {} },
  };
  const builder = (table: string) => {
    const b = {
      select: () => b,
      eq: () => b,
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
    };
    return b;
  };
  return { getSupabaseAdmin: () => ({ from: (table: string) => builder(table) }) };
});

jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: async () => {} }));
jest.mock('@/lib/stage5/financeActualAuthorize', () => ({ authorizeFinanceActual: async () => ({ ok: true }) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/ai-operations/authorize/route') as typeof import('@/app/api/ai-operations/authorize/route');

function call(body: Record<string, unknown>) {
  const req = new Request('http://localhost/api/ai-operations/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer token-1' },
    body: JSON.stringify({ companyId: 'company-1', strategyId: 'strategy-1', ...body }),
  });
  return POST(req);
}

describe('シナリオ7：承認APIの権限（サーバー側）', () => {
  beforeEach(() => {
    mockRole = 'member';
  });

  it('一般社員は、実行計画書（stage4.plan）の承認を受け付けない', async () => {
    mockRole = 'member';
    const res = await call({ operation: 'stage4.plan', projectId: 'own-1', expectedRevision: undefined });
    expect(res.status).toBe(403);
  });

  it('一般社員は、進捗メモ（stage5.progressComment）・財務実績（stage5.financeActual）の承認を受け付けない', async () => {
    mockRole = 'member';
    expect((await call({ operation: 'stage5.progressComment', projectId: 'own-1', actionKey: 'a', expectedBeforeComment: '' })).status).toBe(403);
    expect((await call({ operation: 'stage5.financeActual', projectId: 'own-1', asOf: '2027-03', itemKey: 'x', expectedBeforeKey: '' })).status).toBe(403);
  });

  it('一般社員は、担当でない案件のKPI実績（stage5.kr）の承認を受け付けない（reason: not-assignee）', async () => {
    mockRole = 'member';
    const res = await call({ operation: 'stage5.kr', projectId: 'view-1', asOf: '2027-03' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: 'not-assignee' });
  });

  it('一般社員は、担当の案件のKPI実績（stage5.kr）は承認できる（仕様どおり）', async () => {
    mockRole = 'member';
    const res = await call({ operation: 'stage5.kr', projectId: 'own-1', asOf: '2027-03' });
    expect(res.status).toBe(200);
  });

  it('閲覧のみの権限（viewer）は、KPI実績の承認も受け付けない', async () => {
    mockRole = 'viewer';
    const res = await call({ operation: 'stage5.kr', projectId: 'own-1', asOf: '2027-03' });
    expect(res.status).toBe(403);
  });

  it('管理職は、担当でない案件のKPI実績も承認できる（管理職は担当判定の対象外）', async () => {
    mockRole = 'manager';
    const res = await call({ operation: 'stage5.kr', projectId: 'view-1', asOf: '2027-03' });
    expect(res.status).toBe(200);
  });

  it('承認APIは、案件IDを戦略内の案件と照合する（ほかの案件IDは拒否する）', async () => {
    mockRole = 'manager';
    const res = await call({ operation: 'stage5.kr', projectId: 'no-such-project', asOf: '2027-03' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'forbidden', reason: 'project-missing' });
  });
});
