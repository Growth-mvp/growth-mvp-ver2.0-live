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

describe('STAGE3 部門間調整から確定までの一連の流れ', () => {
  it('① 全候補を不採用にして確定できる', async () => {
    await save({ ...emptyWorkspaceState(), selections: [missionEdit()] });
    const candidates = await analyzeNow({ candidates: [candidateReply()] });
    await save({
      ...emptyWorkspaceState(),
      selections: [missionEdit()],
      analysis: analysisOf(candidates),
      candidateDecisions: { [candidates[0].id]: 'rejected' },
    });
    await verifyNow({ candidates: [] });

    const res = await confirmNow();
    expect(res.status).toBe(200);
    expect(tables.strategy_data[0].departments).toMatchObject([{ id: 'd-sales', mission: '既存顧客の深耕を最優先する' }, { id: 'd-mkt' }]);
    expect((await readState()).state.status).toBe('confirmed');
  });

  it('② 一部採用→調整後の戦略を生成→再検証→確定できる（不採用の候補は確定を止めない）', async () => {
    const candidates = await analyzeNow({
      candidates: [candidateReply(), candidateReply({ title: '別の重複', planRefs: [{ departmentKey: 'id:d-sales', projectId: 'id:p-1' }, { departmentKey: 'id:d-mkt', projectId: 'id:p-2' }] })],
    });
    const adoptedId = candidates[0].id;
    await save({
      ...emptyWorkspaceState(),
      analysis: analysisOf(candidates),
      candidateDecisions: { [adoptedId]: 'adopted', [candidates[1].id]: 'rejected' },
    });

    mockCreate.mockResolvedValueOnce(
      llmReply({
        departments: [{ departmentKey: 'id:d-sales', generated: { interDeptCollab: ['既存顧客の担当は営業部が持つ'] } }],
      }),
    );
    const dialogue = [{ candidateId: adoptedId, topic: '既存顧客の担当をどちらが持つか', result: '営業が担当し、マーケはリストを渡す' }];
    const regen = await regenerate(
      req('stage3/adjustment/regenerate', { companyId: C1, strategyId: S1, candidates: [candidates[0]], dialogue }),
    );
    expect(regen.status).toBe(200);
    const regenJson = await regen.json();
    const pending: Selection[] = regenJson.departments.flatMap((d: { departmentKey: string; departmentName: string; proposals: Array<{ item: string; proposed: Record<string, unknown>; base: Record<string, unknown> }> }) =>
      d.proposals.map((p) => ({ departmentKey: d.departmentKey, departmentName: d.departmentName, item: p.item as Selection['item'], proposed: p.proposed, base: p.base, decision: 'applied' as const })),
    );
    expect(pending.length).toBeGreaterThan(0);

    await save({ ...emptyWorkspaceState(), analysis: analysisOf(candidates), candidateDecisions: { [adoptedId]: 'adopted', [candidates[1].id]: 'rejected' }, selections: pending });

    const verification = await verifyNow({ candidates: [] });
    expect(verification.verification.candidates).toEqual([]);

    const res = await confirmNow();
    expect(res.status).toBe(200);
    expect(JSON.stringify(tables.strategy_data[0].departments)).toContain('既存顧客の担当は営業部が持つ');
  });

  it('③ 再検証で新しい候補が出ても、不採用と判断すれば確定できる', async () => {
    await save({ ...emptyWorkspaceState(), selections: [missionEdit()], analysis: analysisOf([]) });
    const verification = await verifyNow({ candidates: [candidateReply({ kind: 'inconsistency', title: '再検証で見つかった不整合' })] });
    const newCandidate = verification.verification.candidates[0];
    expect(newCandidate).toBeDefined();

    const { state } = await readState();
    const blocked = await confirmNow();
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: 'verification_undecided' });

    await save({
      ...state,
      verificationDecisions: { ...(state.verificationDecisions ?? {}), [verificationIssueKey(newCandidate)]: 'rejected' },
    });
    expect((await confirmNow()).status).toBe(200);
  });

  it('④ 再検証で新しい候補を採用→変更案を作る→再検証→確定できる', async () => {
    await save({ ...emptyWorkspaceState(), selections: [missionEdit()], analysis: analysisOf([]) });
    const verification = await verifyNow({ candidates: [candidateReply({ kind: 'inconsistency', title: '再検証で見つかった不整合' })] });
    const found = verification.verification.candidates[0];

    const { state } = await readState();
    const adopted = decideVerificationCandidate(state, found, 'adopted');
    expect(adopted).not.toBeNull();
    const adoptedState = adopted as WorkspaceState;
    const adoptedCandidate = adoptedState.analysis!.candidates.at(-1)!;
    expect(adoptedState.candidateDecisions[adoptedCandidate.id]).toBe('adopted');
    await save(adoptedState);

    mockCreate.mockResolvedValueOnce(
      llmReply({
        proposals: [
          {
            candidateId: adoptedCandidate.id,
            proposal: '営業部を主担当とし、マーケ部はリストを提供する。',
            changes: [{ departmentKey: 'id:d-sales', projectId: 'id:p-1', item: 'project', change: '既存顧客の担当を営業部に一本化する' }],
          },
        ],
      }),
    );
    const proposed = await propose(req('stage3/adjustment/propose', { companyId: C1, strategyId: S1, candidates: [adoptedCandidate] }));
    expect(proposed.status).toBe(200);
    const proposals = (await proposed.json()).proposals;
    expect(proposals).toHaveLength(1);

    const reread = await readState();
    await save({ ...reread.state, adjustmentProposals: proposals });

    const again = await verifyNow({ candidates: [] });
    expect(again.verification.round).toBe(2);
    expect((await confirmNow()).status).toBe(200);
  });

  it('⑤ 再分析しても、同じ論点の既存の判断は残り、新しい論点だけ判断を求める', async () => {
    const first = await analyzeNow({ candidates: [candidateReply()] });
    const prior: WorkspaceState = {
      ...emptyWorkspaceState(),
      analysis: analysisOf(first),
      candidateDecisions: { [first[0].id]: 'adopted' },
      dialogue: [{ candidateId: first[0].id, topic: '既存顧客の担当をどちらが持つか', result: '営業が担当する' }],
    };
    const again = await analyzeNow({
      candidates: [candidateReply({ title: '表現を変えた同じ論点' }), candidateReply({ kind: 'collaboration', title: '新しい論点', planRefs: [{ departmentKey: 'id:d-mkt', projectId: 'id:p-2' }, { departmentKey: 'id:d-sales', projectId: 'id:p-1' }] })],
    });
    const carried = carryJudgmentsToCandidates(prior, again);
    expect(carried.candidateDecisions[again[0].id]).toBe('adopted');
    expect(carried.candidateDecisions[again[1].id]).toBeUndefined();
    expect(carried.dialogue[0]).toMatchObject({ candidateId: again[0].id, result: '営業が担当する' });
  });

  it('⑥ 旧形式の保存データ（再検証・判断の記録なし）から確定まで進める', async () => {
    tables.stage3_strategy_books.push({
      strategy_id: S1,
      company_id: C1,
      version: 2,
      state: {
        schemaVersion: 1,
        status: 'draft',
        drafts: [],
        analysis: { draftId: null, draftVersion: null, createdAt: '2026-11-01T00:00:00.000Z', candidates: [], rejectedCandidates: 0, rejectedReferences: 0, outdated: false },
        candidateDecisions: {},
        dialogue: [],
        selections: [missionEdit()],
        projectSelections: [],
        projectEdits: [],
        projectRemovals: [],
        projectProposals: [],
        confirmed: null,
      },
    });
    await verifyNow({ candidates: [] });
    expect((await confirmNow()).status).toBe(200);
    expect(tables.strategy_data[0].departments).toMatchObject([{ id: 'd-sales', mission: '既存顧客の深耕を最優先する' }, { id: 'd-mkt' }]);
  });

  it('⑦ 画面を読み直しても、採否・再検証の判断が戻る', async () => {
    const candidates = await analyzeNow({ candidates: [candidateReply()] });
    const decisions = {
      candidateDecisions: { [candidates[0].id]: 'rejected' as const },
      verificationDecisions: { 'inconsistency|id:d-sales/id:p-1': 'rejected' as const },
    };
    await save({ ...emptyWorkspaceState(), analysis: analysisOf(candidates), ...decisions });
    const reloaded = (await readState()).state;
    expect(reloaded.candidateDecisions).toEqual(decisions.candidateDecisions);
    expect(reloaded.verificationDecisions).toEqual(decisions.verificationDecisions);
    expect(reloaded.analysis?.candidates[0].id).toBe(candidates[0].id);
  });

  it('⑧ 確定後は、採用した変更だけが正式データに反映され、草案の内容は入らない', async () => {
    await save({ ...emptyWorkspaceState(), selections: [missionEdit()], analysis: analysisOf([]) });
    await verifyNow({ candidates: [] });
    expect((await confirmNow()).status).toBe(200);

    const official = tables.strategy_data[0].departments as Array<{ id: string; mission: string; projects: Array<{ id: string }> }>;
    expect(official[0].mission).toBe('既存顧客の深耕を最優先する');
    expect(official[0].projects.map((p) => p.id)).toEqual(['p-1']);
    expect(official[1].mission).toBe('見込み客の獲得');
    const { state } = await readState();
    expect(state.status).toBe('confirmed');
    expect(state.confirmed).not.toBeNull();
  });
});

describe('確定前に採用した新規プロジェクトを対象にする分析（本番不具合の回帰テスト）', () => {
  const newProjectDraft = {
    draftId: 'draft-r1',
    kind: 'regenerated' as const,
    version: 1,
    createdAt: '2026-11-12T00:00:00.000Z',
    departments: [
      { id: 'd-sales', name: '営業部', projects: [{ id: 'p-1', title: '既存顧客の再受注施策' }] },
      { id: 'd-mkt', name: 'マーケティング部', projects: [{ id: 'p-2', title: '既存顧客向けセミナー' }] },
    ],
    newProjects: [
      { departmentKey: 'id:d-sales', candidateId: 'np-1a2b3c4d', project: { title: '新規の配送施策', reason: '理由', hypothesis: null, description: null } },
    ],
  };
  const adoptedNewProject = {
    departmentKey: 'id:d-sales',
    departmentName: '営業部',
    candidateId: 'np-1a2b3c4d',
    title: '新規の配送施策',
    decision: 'applied' as const,
  };
  const withAdoptedNewProject = (): WorkspaceState => ({
    ...emptyWorkspaceState(),
    drafts: [newProjectDraft],
    projectSelections: [adoptedNewProject],
  });

  /* 分析のAIは、プロンプトに載った計画IDを使って候補を返す（実際のAIと同じ参照のしかた） */
  function analysisReplyUsingPromptIds(title: string, refs: (plannedId: string) => Array<{ departmentKey: string; projectId: string }>) {
    return (params: { messages: Array<{ content: unknown }> }) => {
      const sent = String(params.messages[1].content);
      const hit = new RegExp(`計画ID=(\\S+): ${title}`).exec(sent);
      if (!hit) throw new Error(`計画ID（${title}）がAIに渡されていない`);
      return llmReply({ candidates: [candidateReply({ planRefs: refs(hit[1]) })] });
    };
  }

  it('採用した新規プロジェクトを指す候補を、実際の保存APIで保存でき、読み直しても残る', async () => {
    await save(withAdoptedNewProject());
    mockCreate.mockImplementationOnce(
      analysisReplyUsingPromptIds('新規の配送施策', (id) => [
        { departmentKey: 'id:d-sales', projectId: id },
        { departmentKey: 'id:d-mkt', projectId: 'id:p-2' },
      ]),
    );
    const analyzed = await analyze(req('stage3/adjustment/analyze', { companyId: C1, strategyId: S1 }));
    expect(analyzed.status).toBe(200);
    const candidates: Candidate[] = (await analyzed.json()).candidates;
    expect(candidates).toHaveLength(1);
    const plannedId = candidates[0].planRefs[0].projectId;

    await save({ ...withAdoptedNewProject(), analysis: analysisOf(candidates), candidateDecisions: { [candidates[0].id]: 'rejected' } });
    const reread = (await readState()).state;
    expect(reread.analysis?.candidates[0].planRefs[0].projectId).toBe(plannedId);
    expect(reread.candidateDecisions).toEqual({ [candidates[0].id]: 'rejected' });
  });

  it('再検証と確定を経ても、分析が指した新規プロジェクトのIDは変わらず、正式データに同じIDで入る', async () => {
    await save(withAdoptedNewProject());
    mockCreate.mockImplementationOnce(
      analysisReplyUsingPromptIds('新規の配送施策', (id) => [
        { departmentKey: 'id:d-sales', projectId: id },
        { departmentKey: 'id:d-mkt', projectId: 'id:p-2' },
      ]),
    );
    const candidates: Candidate[] = (await (await analyze(req('stage3/adjustment/analyze', { companyId: C1, strategyId: S1 }))).json()).candidates;
    const plannedId = candidates[0].planRefs[0].projectId;
    await save({ ...withAdoptedNewProject(), analysis: analysisOf(candidates), candidateDecisions: { [candidates[0].id]: 'rejected' } });

    await verifyNow({ candidates: [] });
    expect((await confirmNow()).status).toBe(200);

    const sales = (tables.strategy_data[0].departments as Array<{ id: string; projects: Array<{ id: string; title: string; sourceCandidateId?: string }> }>)[0];
    const added = sales.projects.find((p) => p.title === '新規の配送施策');
    expect(`id:${added?.id}`).toBe(plannedId);
    expect(added?.sourceCandidateId).toBe('np-1a2b3c4d');
  });

  it('新規プロジェクトを指す候補は、調整案の生成・再検証・判断の保存を経て確定できる', async () => {
    await save(withAdoptedNewProject());
    const refsFor = (id: string) => [
      { departmentKey: 'id:d-sales', projectId: id },
      { departmentKey: 'id:d-mkt', projectId: 'id:p-2' },
    ];
    mockCreate.mockImplementationOnce(analysisReplyUsingPromptIds('新規の配送施策', refsFor));
    const [candidate]: Candidate[] = (await (await analyze(req('stage3/adjustment/analyze', { companyId: C1, strategyId: S1 }))).json()).candidates;
    const plannedId = candidate.planRefs[0].projectId;
    await save({ ...withAdoptedNewProject(), analysis: analysisOf([candidate]), candidateDecisions: { [candidate.id]: 'adopted' } });

    mockCreate.mockResolvedValueOnce(
      llmReply({
        proposals: [
          {
            candidateId: candidate.id,
            proposal: '営業部が新規の配送施策を担当し、マーケ部はリストを渡す。',
            changes: [{ departmentKey: 'id:d-sales', projectId: plannedId, item: 'project', change: '新規の配送施策の対象顧客を絞る' }],
          },
        ],
      }),
    );
    const proposed = await propose(req('stage3/adjustment/propose', { companyId: C1, strategyId: S1, candidates: [candidate] }));
    expect(proposed.status).toBe(200);
    const proposals = (await proposed.json()).proposals;
    expect(proposals).toHaveLength(1);
    const { state: afterPropose } = await readState();
    await save({ ...afterPropose, adjustmentProposals: proposals });

    mockCreate.mockImplementationOnce(analysisReplyUsingPromptIds('新規の配送施策', refsFor));
    const verifiedRes = await verify(req('stage3/adjustment/verify', { companyId: C1, strategyId: S1 }));
    expect(verifiedRes.status).toBe(200);
    const verified = await verifiedRes.json();
    expect(verified.persisted).toBe(true);
    expect(verified.verification.candidates).toHaveLength(1);
    const found = verified.verification.candidates[0];

    const { state } = await readState();
    await save({ ...state, verificationDecisions: { [verificationIssueKey(found)]: 'rejected' } });
    expect((await confirmNow()).status).toBe(200);
    expect(JSON.stringify(tables.strategy_data[0].departments)).toContain('新規の配送施策');
  });

  it('分析結果が0件でも、分析済みとして保存でき、確定できる', async () => {
    await save({ ...withAdoptedNewProject(), analysis: analysisOf([]) });
    await verifyNow({ candidates: [] });
    expect((await confirmNow()).status).toBe(200);
  });

  it('存在しない新規プロジェクトのIDを指す候補は、引き続き拒否する', async () => {
    await save(withAdoptedNewProject());
    mockCreate.mockImplementationOnce(
      analysisReplyUsingPromptIds('新規の配送施策', (id) => [
        { departmentKey: 'id:d-sales', projectId: id },
        { departmentKey: 'id:d-mkt', projectId: 'id:p-2' },
      ]),
    );
    const [valid]: Candidate[] = (await (await analyze(req('stage3/adjustment/analyze', { companyId: C1, strategyId: S1 }))).json()).candidates;
    const forged: Candidate = { ...valid, planRefs: [{ ...valid.planRefs[0], projectId: 'id:p-np-ffffffff' }, valid.planRefs[1]] };
    const { version } = await readState();
    const res = await PUT(
      putReq({
        companyId: C1,
        strategyId: S1,
        expectedVersion: version,
        state: { ...withAdoptedNewProject(), analysis: analysisOf([forged]) },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'analysis_candidates_invalid' });
  });

  it('旧形式（草案の版を指す分析）の保存データは、今まで通り保存と確定ができる', async () => {
    const legacyDraft = {
      ...newProjectDraft,
      newProjects: [],
      departments: [
        { id: 'd-sales', name: '営業部', projects: [{ id: 'p-1', title: '既存顧客の再受注施策' }] },
        { id: 'd-mkt', name: 'マーケティング部', projects: [{ id: 'p-2', title: '既存顧客向けセミナー' }] },
      ],
    };
    const legacyCandidate: Candidate = {
      id: 'adj-1',
      kind: 'duplicate',
      title: '既存顧客への重複施策',
      summary: '営業とマーケが同じ既存顧客を対象にしている。',
      departments: [
        { departmentKey: 'id:d-sales', name: '営業部' },
        { departmentKey: 'id:d-mkt', name: 'マーケティング部' },
      ],
      planRefs: [
        { departmentKey: 'id:d-sales', projectId: 'id:p-1', departmentName: '営業部', projectTitle: '既存顧客の再受注施策' },
        { departmentKey: 'id:d-mkt', projectId: 'id:p-2', departmentName: 'マーケティング部', projectTitle: '既存顧客向けセミナー' },
      ],
      dialogueTopics: ['既存顧客の担当をどちらが持つか'],
    } as Candidate;
    const legacyAnalysis = { ...analysisOf([legacyCandidate]), draftId: 'draft-r1', draftVersion: 1 };
    const res = await PUT(
      putReq({
        companyId: C1,
        strategyId: S1,
        expectedVersion: 0,
        state: { ...emptyWorkspaceState(), drafts: [legacyDraft], analysis: legacyAnalysis, candidateDecisions: { 'adj-1': 'rejected' } },
      }),
    );
    expect(res.status).toBe(200);
  });
});
