/* STAGE3の部門間調整から確定までを、モックのDBとAIの上で、実際のAPIルートを通して確かめる。
 * 画面の操作（採否・採用・保存）は、画面と同じ純粋関数で作った作業版を、同じ保存APIに書いて再現する。
 * 確かめること：①全候補を不採用で確定 ②一部採用→調整後の生成→再検証→確定 ③再検証の新候補を不採用→確定
 * ④再検証の新候補を採用→変更の反映→確定 ⑤再分析で既存の判断が残る ⑥旧形式の保存データから確定
 * ⑦読み直しで判断が戻る ⑧確定後に正式データ（STAGE4が読む部門データ）へ反映される。 */
const mockCreate = jest.fn();
let tables: Record<string, Array<Record<string, unknown>>> = {};

jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: jest.fn(async () => 'user-1') }));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: jest.fn(async () => true) }));
jest.mock('@/lib/openai', () => ({
  openai: { chat: { completions: { create: (...args: unknown[]) => mockCreate(...args) } } },
}));

import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { POST as analyze } from '@/app/api/stage3/adjustment/analyze/route';
import { POST as propose } from '@/app/api/stage3/adjustment/propose/route';
import { POST as regenerate } from '@/app/api/stage3/adjustment/regenerate/route';
import { POST as verify } from '@/app/api/stage3/adjustment/verify/route';
import { POST as confirm } from '@/app/api/stage3/strategy-book/confirm/route';
import { GET, PUT } from './route';
import { emptyWorkspaceState, type Selection, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import {
  carryJudgmentsToCandidates,
  decideVerificationCandidate,
  verificationIssueKey,
} from '@/lib/cascade/stage3Judgments';

const C1 = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222222';

const officialDepartments = [
  { id: 'd-sales', name: '営業部', mission: '既存顧客の深耕', finalized: true, projects: [{ id: 'p-1', title: '既存顧客の再受注施策' }] },
  { id: 'd-mkt', name: 'マーケティング部', mission: '見込み客の獲得', finalized: true, projects: [{ id: 'p-2', title: '既存顧客向けセミナー' }] },
  { id: 'd-hr', name: '人事部', mission: '採用と定着', finalized: true, projects: [] },
  { id: 'd-it', name: 'IT部', mission: '業務の効率化', finalized: true, projects: [] },
];

type Row = Record<string, unknown>;
type Analysis = NonNullable<WorkspaceState['analysis']>;
type Candidate = Analysis['candidates'][number];

function fakeAdmin() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let op: 'select' | 'insert' | 'update' = 'select';
      let payload: Row = {};
      const matched = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const exec = async (): Promise<{ data: unknown; error: { code?: string } | null }> => {
        if (op === 'insert') {
          const rows = tables[table] ?? [];
          if (rows.some((r) => r.strategy_id === payload.strategy_id)) return { data: null, error: { code: '23505' } };
          rows.push({ ...payload });
          tables[table] = rows;
          return { data: [payload], error: null };
        }
        if (op === 'update') {
          const rows = matched();
          rows.forEach((r) => Object.assign(r, payload));
          return { data: rows.map((r) => ({ version: r.version })), error: null };
        }
        return { data: matched(), error: null };
      };
      const q = {
        select: () => q,
        insert(values: Row) {
          op = 'insert';
          payload = values;
          return q;
        },
        update(values: Row) {
          op = 'update';
          payload = values;
          return q;
        },
        eq(c: string, v: unknown) {
          filters.push((r) => r[c] === v);
          return q;
        },
        limit: () => q,
        maybeSingle: () => exec().then((r) => ({ data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error })),
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return exec().then(resolve, reject);
        },
      };
      return q;
    },
    rpc: async (name: string, a: Row) => {
      if (name !== 'stage3_confirm_strategy_book') return { data: null, error: { message: 'unknown function' } };
      const strategy = tables.strategy_data.find((s) => s.id === a.p_strategy_id);
      const book = tables.stage3_strategy_books.find((b) => b.strategy_id === a.p_strategy_id);
      if (!strategy || !book) return { data: null, error: { message: 'strategy_mismatch' } };
      if (strategy.revision !== a.p_expected_revision) return { data: null, error: { message: 'revision_changed' } };
      if (book.version !== a.p_expected_version) return { data: null, error: { message: 'version_conflict' } };
      strategy.departments = a.p_departments;
      strategy.revision = Number(strategy.revision) + 1;
      book.state = a.p_state;
      book.version = Number(book.version) + 1;
      return { data: [{ revision: strategy.revision, version: book.version }], error: null };
    },
  };
}

function req(path: string, body: unknown) {
  return new Request(`http://localhost/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer token' },
    body: JSON.stringify(body),
  });
}

function putReq(body: unknown) {
  return new Request('http://localhost/api/stage3/strategy-book', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: 'Bearer token' },
    body: JSON.stringify(body),
  });
}

async function readState(): Promise<{ version: number; state: WorkspaceState }> {
  const res = await GET(new Request(`http://localhost/api/stage3/strategy-book?companyId=${C1}&strategyId=${S1}`, { headers: { authorization: 'Bearer token' } }));
  const json = await res.json();
  return { version: json.version, state: json.state };
}

/* 作業版を保存する（画面の保存と同じAPI）。版は読み直した値を使う */
async function save(state: WorkspaceState): Promise<number> {
  const { version } = await readState().catch(() => ({ version: 0 }));
  const res = await PUT(putReq({ companyId: C1, strategyId: S1, expectedVersion: version, state }));
  expect(res.status).toBe(200);
  return (await res.json()).version;
}

const llmReply = (payload: unknown) => ({ choices: [{ message: { content: JSON.stringify(payload) } }] });

const candidateReply = (overrides: Record<string, unknown> = {}) => ({
  kind: 'duplicate',
  title: '既存顧客への重複施策',
  summary: '営業の再受注施策とマーケのセミナーが同じ既存顧客を狙っている。',
  departmentKeys: ['id:d-sales', 'id:d-mkt'],
  planRefs: [
    { departmentKey: 'id:d-sales', projectId: 'id:p-1' },
    { departmentKey: 'id:d-mkt', projectId: 'id:p-2' },
  ],
  dialogueTopics: ['既存顧客の担当をどちらが持つか'],
  ...overrides,
});

/* 一部の部門で、ミッションの文章を直した作業版（STEP3の編集に相当）。基準は正式データの現在値 */
const missionEdit = (): Selection => ({
  departmentKey: 'id:d-sales',
  departmentName: '営業部',
  item: 'mission',
  proposed: { mission: '既存顧客の深耕を最優先する' },
  base: { mission: '既存顧客の深耕' },
  decision: 'applied',
});

const analysisOf = (candidates: Candidate[]): Analysis => ({
  draftId: null,
  draftVersion: null,
  createdAt: '2026-11-29T00:00:00.000Z',
  candidates,
  rejectedCandidates: 0,
  rejectedReferences: 0,
  outdated: false,
});

async function analyzeNow(reply: unknown): Promise<Candidate[]> {
  mockCreate.mockResolvedValueOnce(llmReply(reply));
  const res = await analyze(req('stage3/adjustment/analyze', { companyId: C1, strategyId: S1 }));
  expect(res.status).toBe(200);
  return (await res.json()).candidates;
}

async function verifyNow(reply: unknown) {
  mockCreate.mockResolvedValueOnce(llmReply(reply));
  const res = await verify(req('stage3/adjustment/verify', { companyId: C1, strategyId: S1 }));
  expect(res.status).toBe(200);
  return await res.json();
}

async function confirmNow(): Promise<Response> {
  const { version } = await readState();
  const res = await confirm(
    req('stage3/strategy-book/confirm', {
      companyId: C1,
      strategyId: S1,
      expectedRevision: tables.strategy_data[0].revision,
      expectedVersion: version,
    }),
  );
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockReset();
  tables = {
    company_members: [{ user_id: 'user-1', company_id: C1, role: 'admin' }],
    strategy_data: [
      {
        id: S1,
        company_id: C1,
        revision: 3,
        departments: structuredClone(officialDepartments),
        stage2_final_document_edits: {
          confirmed: { conclusion: '既存顧客の深耕を優先する', confirmedAt: '2026-11-01T00:00:00.000Z' },
        },
        final_story_final: [{ title: '顧客の課題', body: '既存顧客は再発注に時間をかけている' }],
      },
    ],
    stage3_strategy_books: [],
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValue(fakeAdmin());
});


const deptOf = (id: string) => officialDepartments.find((d) => d.id === id)!;
const draftOf = (keys: string[], newProjects: unknown[] = []) => ({
  draftId: `draft-${keys.map((k) => k.replace(/[^A-Za-z0-9]/g, '')).join('-')}`,
  kind: 'initial' as const,
  version: 1,
  createdAt: '2026-11-20T00:00:00.000Z',
  departments: officialDepartments.map((d) => ({ id: d.id, name: d.name, projects: [] })),
  newProjects,
  generatedDepartmentKeys: keys,
}) as unknown as WorkspaceState['drafts'][number];
/* B部門の新規プロジェクトの候補（草案に入っている）。作業の未判断として残す */
const newProjectB = {
  candidateId: 'np-0000beef',
  departmentKey: 'id:d-mkt',
  project: { title: '新規B', reason: '理由', hypothesis: '仮説', description: '内容' },
};
const marketingEdit = (decision: Selection['decision']): Selection => ({
  departmentKey: 'id:d-mkt',
  departmentName: 'マーケティング部',
  item: 'mission',
  proposed: { mission: '見込み客を広げる' },
  base: { mission: '見込み客の獲得' },
  decision,
});
const salesEdit = missionEdit;
const pendingNewProject = {
  departmentKey: 'id:d-mkt',
  departmentName: 'マーケティング部',
  candidateId: 'np-0000beef',
  title: '新規B',
  decision: 'pending' as const,
};
const base = (over: Partial<WorkspaceState>): WorkspaceState => ({ ...emptyWorkspaceState(), ...over }) as WorkspaceState;

/* 分析と検証を通して、確定できる状態にする（候補は与えた結果のとおり） */
async function completeAnalysis(state: WorkspaceState, candidates: Candidate[] = []) {
  await analyzeNow({ candidates: [] });
  await save({ ...state, analysis: analysisOf(candidates), candidateDecisions: Object.fromEntries(candidates.map((c) => [c.id, 'rejected' as const])) });
  await verifyNow({ candidates: [] });
}

const officialOf = () => tables.strategy_data[0].departments as Array<Record<string, unknown>>;

describe('指示書の必須回帰テスト（部分確定・確定APIまで）', () => {
  it('① 4部門登録済みで、A部門だけ戦略書を作成すると、既定の確定対象はA部門のみになる', async () => {
    await completeAnalysis(base({ drafts: [draftOf(['id:d-sales'])], selections: [salesEdit()] }));
    const res = await confirmNow();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scopeDepartmentKeys: ['id:d-sales'] });
  });

  it('② B部門に未判断のプロジェクトがあっても、B部門を対象外にすればA部門を確定できる', async () => {
    const state = base({
      drafts: [draftOf(['id:d-sales', 'id:d-mkt'], [newProjectB])],
      selections: [salesEdit(), marketingEdit('pending')],
      projectSelections: [pendingNewProject],
      scopeDepartmentKeys: ['id:d-sales'],
    });
    await completeAnalysis(state);
    const res = await confirmNow();
    expect(res.status).toBe(200);
  });

  it('③ B部門の未判断・採否・編集データは、A部門の確定後も残る', async () => {
    const state = base({
      drafts: [draftOf(['id:d-sales', 'id:d-mkt'], [newProjectB])],
      selections: [salesEdit(), marketingEdit('pending')],
      projectSelections: [pendingNewProject],
      scopeDepartmentKeys: ['id:d-sales'],
    });
    await completeAnalysis(state);
    expect((await confirmNow()).status).toBe(200);
    const after = (await readState()).state;
    expect(after.selections.find((s) => s.departmentKey === 'id:d-mkt')?.decision).toBe('pending');
    expect(after.projectSelections.find((p) => p.departmentKey === 'id:d-mkt')?.decision).toBe('pending');
    expect(after.drafts[0].generatedDepartmentKeys).toEqual(['id:d-sales', 'id:d-mkt']);
  });

  it('④ A部門を確定後、B部門を追加して確定できる（⑥ A・B間の調整が済むまでは確定しない）', async () => {
    await completeAnalysis(base({ drafts: [draftOf(['id:d-sales'])], selections: [salesEdit(), marketingEdit('pending')], scopeDepartmentKeys: ['id:d-sales'] }));
    expect((await confirmNow()).status).toBe(200);

    const confirmed = (await readState()).state;
    await save({
      ...confirmed,
      status: 'draft',
      confirmed: null,
      drafts: [draftOf(['id:d-sales']), draftOf(['id:d-mkt'])],
      selections: [salesEdit(), marketingEdit('applied')],
      scopeDepartmentKeys: ['id:d-sales', 'id:d-mkt'],
      // 対象を変えたので、前の分析は古い（画面と同じ扱い）
      analysis: confirmed.analysis ? { ...confirmed.analysis, outdated: true } : null,
    });
    // ⑥ 両部門の既存の計画の間で調整が必要なので、分析をし直さないと確定できない
    const blocked = await confirmNow();
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toBe('analysis_outdated');

    await completeAnalysis(base({ ...(await readState()).state }));
    expect((await confirmNow()).status).toBe(200);
  });

  it('⑤ B部門の追加確定後も、A部門の確定状態・正式なプロジェクトが維持される', async () => {
    await completeAnalysis(base({ drafts: [draftOf(['id:d-sales'])], selections: [salesEdit()], scopeDepartmentKeys: ['id:d-sales'] }));
    expect((await confirmNow()).status).toBe(200);
    const salesAfterFirst = structuredClone(officialOf()[0]);

    const confirmed = (await readState()).state;
    await save({
      ...confirmed,
      status: 'draft',
      confirmed: null,
      drafts: [draftOf(['id:d-sales']), draftOf(['id:d-mkt'])],
      selections: [salesEdit(), marketingEdit('applied')],
      scopeDepartmentKeys: ['id:d-sales', 'id:d-mkt'],
    });
    await completeAnalysis(base({ ...(await readState()).state }));
    expect((await confirmNow()).status).toBe(200);

    const after = (await readState()).state;
    expect(after.confirmedDepartmentKeys).toEqual(expect.arrayContaining(['id:d-sales', 'id:d-mkt']));
    expect(officialOf()[0]).toEqual(salesAfterFirst);
  });

  it('⑦ 両部門に変更が必要な調整案を、対象外の部門に反映せず確定完了にしない', async () => {
    const candidates = await analyzeNow({ candidates: [candidateReply()] });
    await save(base({
      drafts: [draftOf(['id:d-sales'])],
      selections: [salesEdit()],
      scopeDepartmentKeys: ['id:d-sales'],
      analysis: analysisOf(candidates),
      candidateDecisions: { [candidates[0].id]: 'adopted' },
    }));
    const before = structuredClone(tables.strategy_data[0].departments);
    const res = await confirmNow();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('scope_adjustment_outside');
    expect(tables.strategy_data[0].departments).toEqual(before);
  });

  it('⑧ 同じ対象・同じ分類でも内容の違う問題は、再検証で誤って除外しない', async () => {
    await save(base({ drafts: [draftOf(['id:d-sales', 'id:d-mkt'])], selections: [salesEdit()], scopeDepartmentKeys: ['id:d-sales', 'id:d-mkt'] }));
    const verified = await verifyNow({
      candidates: [candidateReply({ title: '顧客の重複' }), candidateReply({ title: 'KPIの矛盾', summary: '別の問題の要約' })],
    });
    expect(verified.verification.candidates).toHaveLength(2);
  });

  it('⑨ 既存の全社一括確定（4部門すべてが対象）が正常に動作する', async () => {
    const all = ['id:d-sales', 'id:d-mkt', 'id:d-hr', 'id:d-it'];
    await completeAnalysis(base({ drafts: [draftOf(all)], selections: [salesEdit()] }));
    const res = await confirmNow();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scopeDepartmentKeys: all });
    expect((await readState()).state.confirmedDepartmentKeys).toEqual(all);
  });

  it('⑩ 対象外の事業・部門の正式データは、確定で変わらない', async () => {
    await completeAnalysis(base({
      drafts: [draftOf(['id:d-sales', 'id:d-mkt'])],
      selections: [salesEdit(), marketingEdit('applied')],
      scopeDepartmentKeys: ['id:d-sales'],
    }));
    const outsideBefore = structuredClone(officialOf().slice(1));
    expect((await confirmNow()).status).toBe(200);
    expect(officialOf().slice(1)).toEqual(outsideBefore);
  });
});
