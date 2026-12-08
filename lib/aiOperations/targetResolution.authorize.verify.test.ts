/* 検証（シナリオ6・7）：承認の API（/api/ai-operations/authorize）が、対象の案件と権限を、サーバーで確かめるかを見る。
 * Supabase は差し替えの偽物。実際の DB・OpenAI には接続しない。 */
export {};
let mockRole: string = 'member';
// 案件の進捗（別タブの更新を再現するため、テストから書き換える）
let mockProjectProgress: Record<string, unknown> = {};
const mockAiDraft = { plan: { section2: { actions: [{ order: 1, title: '配送ルートの見直し', dueYm: '2027-03', ownerRole: '配送担当', mechanism: { stateChange: '現在のルートを集計する' }, deliverable: '集計表', exitCondition: '集計表が完成している' }] } } };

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
            { id: 'own-1', title: '新規商談の創出', ownerUserId: 'user-1', okrsV2: [{ id: 'kr-1', label: '商談数', unit: '件' }], executionProgress: mockProjectProgress },
            { id: 'view-1', title: '歩留まり改善', ownerUserId: 'user-9', okrsV2: [{ id: 'kr-2', label: '歩留まり', unit: '%' }], executionProgress: mockProjectProgress },
          ],
        },
      ],
    },
    stage4_plan_documents: { status: 'DRAFT', start_info: { at: '2027-01-01T00:00:00Z' }, ai_draft: mockAiDraft },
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

  it('一般社員は、財務実績（stage5.financeActual）の承認を受け付けない', async () => {
    mockRole = 'member';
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

describe('シナリオ8：進捗メモの承認（担当・権限・対象の変更・重複）', () => {
  const START = '2027-01-01T00:00:00Z';
  const keyOf = () => (require('@/lib/stage5/actionProgress') as typeof import('@/lib/stage5/actionProgress')).actionKeysFor(START, mockAiDraft)[0].key;
  const body = (over: Record<string, unknown>) => ({
    operation: 'stage5.progressComment',
    projectId: 'own-1',
    actionKey: keyOf(),
    expectedBeforeComment: '',
    ...over,
  });
  const recordProgress = (result: string) => {
    mockProjectProgress[keyOf()] = { status: 'NOT_STARTED', result, issue: '', nextAction: '' };
  };

  beforeEach(() => {
    for (const k of Object.keys(mockProjectProgress)) delete mockProjectProgress[k];
  });
  afterEach(() => {
    mockRole = 'member';
  });

  it('担当の一般社員は、本人の担当の案件の進捗メモを承認できる', async () => {
    mockRole = 'member';
    expect((await call(body({ projectId: 'own-1' }))).status).toBe(200);
  });

  it('担当でない一般社員は、他人の担当の案件の進捗メモを承認できない（not_owner）', async () => {
    mockRole = 'member';
    const res = await call(body({ projectId: 'view-1' }));
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe('not_owner');
  });

  it('管理職は、担当でない案件の進捗メモも承認できる', async () => {
    mockRole = 'manager';
    expect((await call(body({ projectId: 'view-1' }))).status).toBe(200);
  });

  it('閲覧のみの権限（viewer）は、進捗メモを承認できない', async () => {
    mockRole = 'viewer';
    expect((await call(body({ projectId: 'own-1' }))).status).toBe(403);
  });

  it('提案後に対象の案件が削除されていれば、承認できない', async () => {
    mockRole = 'member';
    expect((await call(body({ projectId: 'gone-1' }))).status).toBe(403);
  });

  it('提案後に別のタブで進捗が更新されていれば、承認できない（409）', async () => {
    mockRole = 'member';
    recordProgress('別のタブで入力された内容');
    expect((await call(body({ projectId: 'own-1', expectedBeforeComment: '' }))).status).toBe(409);
  });

  it('同じ提案を重複承認しても、保存後の2回目は進捗が変わっているため受け付けない（409）', async () => {
    mockRole = 'member';
    expect((await call(body({ projectId: 'own-1', expectedBeforeComment: '' }))).status).toBe(200);
    recordProgress('1回目の承認で保存された内容');
    expect((await call(body({ projectId: 'own-1', expectedBeforeComment: '' }))).status).toBe(409);
  });

  it('提案後に権限が下がった（viewer）場合は、承認できない', async () => {
    mockRole = 'viewer';
    expect((await call(body({ projectId: 'own-1' }))).status).toBe(403);
  });
});

describe('シナリオ8（依頼の段階）：担当でない一般社員の進捗メモは、入力案を作らず断る', () => {
  it('担当でない一般社員には、他人の案件の進捗メモの入力案を作らない', async () => {
    const { requestStage5ProgressComment, parseStage5ProgressCommentIntent } = require('./stage5ProgressComment') as typeof import('./stage5ProgressComment');
    const intent = parseStage5ProgressCommentIntent('「歩留まり改善」の実施事項「検品工程を見直す」の進捗メモを「検証を開始」に更新して');
    expect(intent).not.toBeNull();
    const departments = [{ name: '営業部', projects: [
      { id: 'own-1', title: '新規商談の創出', ownerUserId: 'user-1' },
      { id: 'view-1', title: '歩留まり改善', ownerUserId: 'user-9' },
    ] }];
    const r = await requestStage5ProgressComment({
      text: '「歩留まり改善」の実施事項「検品工程を見直す」の進捗メモを「検証を開始」に更新して', intent: intent!, companyId: 'company-1', strategyId: 'strategy-1',
      userId: 'user-1', role: 'member', departments, selectedProjectId: null, contextTitle: null,
    });
    expect(r.kind).toBe('message');
    expect(r.kind === 'message' && r.text).toContain('担当者か管理職');
  });
});
