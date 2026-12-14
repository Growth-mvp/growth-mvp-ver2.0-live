/* 検証（シナリオ1〜7）：AIの操作の対象（案件）が、どの入力で決まるかを、ネットワークなしで確かめる。
 * 操作の対象は、指示の語句・指示語（この／先ほど／私の担当）・閲覧中・会話・担当情報の範囲だけで決まり、一意に決まらなければ提案を作らない。 */
import { requestStage4, type Stage4ProjectRef } from './stage4Client';
import { resolveProjectTarget } from './projectTarget';
import { parseStage4Intent } from './stage4';
import { parseStage5KrIntent } from './stage5Kr';
import { parseStage5ProgressCommentIntent } from './stage5ProgressComment';
import { parseStage5FinanceActualIntent } from './stage5FinanceActual';
import { proposalBlockReason } from './guard';
import type { OperationProposal } from './instruction';
import type { PlanDocRecord } from '@/lib/stage4/plan/planDocumentStore';

jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
// 計画書の読み込みだけを差し替える（対象の案件キーは、リクエストの projectId で確かめる）
const mockRecord = {} as PlanDocRecord;
jest.mock('@/lib/stage4/plan/planClient', () => ({
  createRemotePlanStore: () => ({ load: async () => ({ status: 'FOUND', record: mockRecord }) }),
  createRemotePlanOps: () => ({}),
}));

// 本人の担当（相談で話題にした案件）・閲覧中の案件・ほかの案件
const OWN: Stage4ProjectRef = { departmentName: '営業部', projectId: 'own-1', title: '新規商談の創出', ownerUserId: 'user-1' };
const VIEWED: Stage4ProjectRef = { departmentName: '製造部', projectId: 'view-1', title: '歩留まり改善', ownerUserId: 'user-2' };
const OTHER: Stage4ProjectRef = { departmentName: '人事部', projectId: 'hr-1', title: '採用計画', ownerUserId: 'user-3' };
const ALL = [OWN, VIEWED, OTHER];

const KPI_RECORD = {
  aiDraft: {
    plan: {
      section1: { goalState: { text: '既存の目的。' } },
      section2: { actions: [] },
      section3: { kpis: [{ key: 'deals', label: '商談数', target: 20, unit: '件' }] },
    },
  },
  userEdits: {},
  version: 3,
} as unknown as PlanDocRecord;

function setRecord(record: PlanDocRecord) {
  Object.assign(mockRecord, record);
}

const ACTOR_MANAGER = { userId: 'user-1', memberships: [{ companyId: 'company-1', role: 'manager' }] };

function baseArgs(over: Partial<Parameters<typeof requestStage4>[0]>): Parameters<typeof requestStage4>[0] {
  const text = over.text ?? '';
  return {
    intent: parseStage4Intent(text) ?? ({ kind: 'save' } as const),
    text,
    companyId: 'company-1',
    strategyId: 'strategy-1',
    actor: ACTOR_MANAGER,
    projects: ALL,
    excludedTitles: [],
    selectedProjectId: null,
    now: new Date('2026-12-08T00:00:00Z'),
    pathnameNow: '/okr',
    hasPendingStage4: false,
    ...over,
  };
}

beforeEach(() => {
  setRecord(KPI_RECORD);
});

const resolve = (text: string, viewedProjectId: string | null, extra: { viewedTitle?: string | null; conversationProjectId?: string | null; userId?: string | null } = {}) =>
  resolveProjectTarget({ text, projects: ALL, viewedProjectId, ...extra });

describe('シナリオ4：指示に案件名を含めると、その案件を対象にする', () => {
  it('名前が一意に一致すれば、閲覧中の案件（選択・URL）より名前の案件を選ぶ', () => {
    expect(resolve('新規商談の創出の目的に品質指標を追加して', 'view-1', { viewedTitle: '歩留まり改善' })).toBe(OWN);
  });

  it('名前が複数一致し、閲覧中の案件がその中になければ、決めずに null（聞き返す）', () => {
    expect(resolve('新規商談の創出と採用計画の目的を変えて', 'view-1')).toBeNull();
  });

  it('名前が指す案件を、requestStage4 が提案の対象（projectId）にする', async () => {
    const r = await requestStage4(baseArgs({
      text: '新規商談の創出のKPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal).toMatchObject({ kind: 'stage4.plan', projectId: 'own-1', projectTitle: '新規商談の創出' });
  });
});

describe('シナリオ3：「この」「今見ている」と閲覧中の案件を指したとき、その案件が対象になる', () => {
  it('指示語（この）があれば、閲覧中の案件を選ぶ', () => {
    expect(resolve('この目的に品質指標を追加して', 'view-1')).toBe(VIEWED);
  });

  it('requestStage4 の提案は、閲覧中の案件（view-1）を指し、提案に案件名を示す', async () => {
    const r = await requestStage4(baseArgs({
      text: 'このKPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
      viewedProjectCompanyId: 'company-1',
      viewedProjectStrategyId: 'strategy-1',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal).toMatchObject({ projectId: 'view-1', projectTitle: '歩留まり改善', viewedProjectId: 'view-1' });
  });
});

describe('シナリオ5：名前がなく、候補が複数あるとき', () => {
  it('選択もURLの案件もなければ、対象を決めない（null・聞き返す）', () => {
    expect(resolve('目的に品質指標を追加して', null)).toBeNull();
  });

  it('閲覧中の案件があっても、指示語がなければ黙って選ばず、対象を決めない（null・聞き返す）', () => {
    expect(resolve('目的に品質指標を追加して', 'view-1')).toBeNull();
  });

  it('requestStage4 は、案件を決めずに、どの施策か聞き返す（提案を作らない）', async () => {
    const r = await requestStage4(baseArgs({ text: 'KPI「商談数」の目標値を30件に変更して' }));
    expect(r).toEqual({ kind: 'message', text: 'どの施策の実行計画書か教えてください（施策の名前を含めて指示してください）。' });
  });

});

describe('シナリオ1・2：相談していた本人の担当案件を、名前なしで指す変更', () => {
  it('「先ほどの」と指す変更指示は、直近の相談で選ばれていた案件（own-1）を対象にする（閲覧中の案件ではない）', async () => {
    const r = await requestStage4(baseArgs({
      text: '先ほどのKPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
      conversationProjectId: 'own-1',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal.projectId).toBe('own-1');
  });

  it('「先ほど」の指示でも、直近の相談の案件が無ければ対象を決めない（閲覧中の案件を選ばない）', () => {
    expect(resolve('先ほどの目標を30件に変更して', 'view-1', { conversationProjectId: null })).toBeNull();
  });

  it('「私の担当」の指示は、本人が担当する案件（own-1）を対象にする（閲覧中の案件ではない）', () => {
    expect(resolve('私の担当の商談数の目標を30件に変更して', 'view-1', { userId: 'user-1' })).toBe(OWN);
  });

  it('「私の担当」でも、本人の担当が特定できなければ対象を決めない', () => {
    expect(resolve('私の担当の商談数の目標を30件に変更して', 'view-1', { userId: 'user-9' })).toBeNull();
  });

  it('「先ほどの目標を変更して」は、どの操作の指示にも解釈されない（案件に変更は作られない）', () => {
    const text = '先ほどの目標を変更して';
    expect(parseStage4Intent(text)).toBeNull();
    expect(parseStage5KrIntent(text)).toBeNull();
    expect(parseStage5ProgressCommentIntent(text)).toBeNull();
    expect(parseStage5FinanceActualIntent(text)).toBeNull();
  });
});

describe('シナリオ6：提案の後に閲覧・選択が変わっても、提案の対象は作成時の案件に固定される', () => {
  it('明示的な案件指定の承認は、現在表示中の施策に依存しない', () => {
    const proposal = {
      kind: 'stage5.kr', pathname: '/execution', companyId: 'company-1', strategyId: 'strategy-1',
      projectId: 'own-1', departmentName: '営業部', projectTitle: '新規商談の創出', krId: 'kr-1', krLabel: '商談数', unit: '件',
      asOf: '2027-03', value: 5, beforeKey: '|', beforeValue: null, beforeAsOf: null,
    } as unknown as OperationProposal;
    // 画面が同じ（画面・企業・戦略が変わらない）なら、選択が Y に変わっても破棄しない
    expect(proposalBlockReason(proposal, { companyId: 'company-1', strategyId: 'strategy-1', pathname: '/execution', dirty: false })).toBeNull();
  });

  it('表示中の施策に依存した案は、対象IDを含めて作成する', async () => {
    const r = await requestStage4(baseArgs({ text: 'このKPI「商談数」の目標値を30件に変更して', selectedProjectId: 'view-1', viewedProjectCompanyId: 'company-1', viewedProjectStrategyId: 'strategy-1' }));
    expect(r.kind).toBe('proposal');
    if (r.kind === 'proposal') expect(r.proposal).toMatchObject({ viewedProjectId: 'view-1', projectId: 'view-1' });
  });

  it('明示案件が画面内外で曖昧なら、古いURLタイトルに頼らず聞き返す', async () => {
    const r = await requestStage4(baseArgs({ text: 'このKPIを変えて', selectedProjectId: 'gone' }));
    expect(r.kind).toBe('message');
  });

  it('画面（パス）が変わった入力案は、承認の直前に破棄される', () => {
    const proposal = {
      kind: 'stage4.plan', pathname: '/okr', companyId: 'company-1', strategyId: 'strategy-1',
      projectId: 'view-1', departmentName: '製造部', projectTitle: '歩留まり改善', expectedVersion: 3, changes: [], edits: {},
    } as unknown as OperationProposal;
    expect(proposalBlockReason(proposal, { companyId: 'company-1', strategyId: 'strategy-1', pathname: '/stage1', dirty: false }))
      .toMatchObject({ discard: true });
  });
});

describe('シナリオ7：権限（コードの判定の単体）', () => {
  // 動作の確認は、この下の route テスト（authorize API）で行う。ここは、クライアントの判定表を確かめる。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const guard = require('./guard') as typeof import('./guard');

  it.each([
    ['stage4.plan', 'manager'],
    ['stage4.adopt', 'manager'],
    ['stage5.progressComment', 'manager'],
    ['stage5.financeActual', 'manager'],
    ['stage6.input', 'manager'],
    ['stage1.issue', 'manager'],
  ] as const)('%s は一般社員（member）には要求されず、管理職以上が必要と判定される', (kind, required) => {
    expect(guard.proposalRequiredRole({ kind } as unknown as OperationProposal)).toBe(required);
    expect(guard.roleMeetsRequirement('member', required)).toBe(false);
    expect(guard.roleMeetsRequirement('manager', required)).toBe(true);
  });

  it('stage5.kr（KPI実績）だけは、一般社員も「担当の施策」に限って登録できる（仕様：担当者判定はサーバーで行う）', () => {
    expect(guard.proposalRequiredRole({ kind: 'stage5.kr' } as unknown as OperationProposal)).toBe('member');
    expect(guard.roleMeetsRequirement('member', 'member')).toBe(true);
    expect(guard.roleMeetsRequirement('viewer', 'member')).toBe(false);
  });

  it('相談からの経営課題の直接反映（<<OP>>）は、一般社員では許可されない', () => {
    const { allowConsultCandidate } = require('@/lib/aiOperations/consultOperation') as typeof import('@/lib/aiOperations/consultOperation');
    const text = '経営課題として新規商談が増えないことを記録して';
    expect(allowConsultCandidate({ lastUser: text, openProposal: false, role: 'member', enabled: true })).toBe(false);
    expect(allowConsultCandidate({ lastUser: text, openProposal: false, role: 'viewer', enabled: true })).toBe(false);
    expect(allowConsultCandidate({ lastUser: text, openProposal: false, role: 'manager', enabled: true })).toBe(true);
  });

  it('相談からの提案（<<PROPOSE>>）は、一般社員の画面には入らない（経営課題・戦略の提案とも）', () => {
    const { newChatProposal } = require('@/lib/aiOperations/proposalState') as typeof import('@/lib/aiOperations/proposalState');
    const identity = { userId: 'user-1', companyId: 'company-1', strategyId: 'strategy-1' };
    const st = { stage1Issues: [], ceoIntent: '' } as never;
    const issue = { kind: 'stage1.issue', title: '新規商談が増えない', description: '' };
    const stage2 = { kind: 'ceo.append', text: '顧客を広げる' };
    expect(newChatProposal(issue, identity, st, 'member', 0)).toBeUndefined();
    expect(newChatProposal(issue, identity, st, 'manager', 0)).toBeDefined();
    expect(newChatProposal(stage2, identity, st, 'manager', 0)).toBeUndefined();
    expect(newChatProposal(stage2, identity, st, 'admin', 0)).toBeDefined();
  });
});
