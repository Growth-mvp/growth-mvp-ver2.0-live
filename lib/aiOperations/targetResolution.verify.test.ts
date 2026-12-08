/* 検証（シナリオ1〜7）：AIの操作の対象（案件）が、どの入力で決まるかを、ネットワークなしで確かめる。
 * 「[既知の不具合]」で始まるテストは、現在の挙動が仕様と異なることを記録する（it.failing）。修正されて通るようになったら、このテストを it に戻す。修正はしていない。 */
import { pickProject, requestStage4, type Stage4ProjectRef } from './stage4Client';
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
const OWN: Stage4ProjectRef = { departmentName: '営業部', projectId: 'own-1', title: '新規商談の創出' };
const VIEWED: Stage4ProjectRef = { departmentName: '製造部', projectId: 'view-1', title: '歩留まり改善' };
const OTHER: Stage4ProjectRef = { departmentName: '人事部', projectId: 'hr-1', title: '採用計画' };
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
    contextTitle: null,
    now: new Date('2026-12-08T00:00:00Z'),
    pathnameNow: '/okr',
    hasPendingStage4: false,
    ...over,
  };
}

beforeEach(() => {
  setRecord(KPI_RECORD);
});

describe('シナリオ4：指示に案件名を含めると、その案件を対象にする', () => {
  it('名前が一意に一致すれば、閲覧中の案件（選択・URL）より名前の案件を選ぶ', () => {
    expect(pickProject('新規商談の創出の目的に品質指標を追加して', ALL, 'view-1', '歩留まり改善')).toBe(OWN);
  });

  it('名前が複数一致し、閲覧中の案件がその中になければ、決めずに null（聞き返す）', () => {
    expect(pickProject('新規商談の創出と採用計画の目的を変えて', ALL, 'view-1', null)).toBeNull();
  });

  it('名前が指す案件を、requestStage4 が提案の対象（projectId）にする', async () => {
    const r = await requestStage4(baseArgs({
      text: '新規商談の創出のKPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
      contextTitle: '歩留まり改善',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal).toMatchObject({ kind: 'stage4.plan', projectId: 'own-1', projectTitle: '新規商談の創出' });
  });
});

describe('シナリオ3：名前がなく閲覧中の案件を選んでいるとき、その案件が対象になる（明示の意図）', () => {
  it('選択中の案件が、名前のない指示の対象になる', () => {
    expect(pickProject('目的に品質指標を追加して', ALL, 'view-1', null)).toBe(VIEWED);
  });

  it('requestStage4 の提案は、閲覧中の案件（view-1）を指し、提案に案件名を示す', async () => {
    const r = await requestStage4(baseArgs({
      text: 'KPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal).toMatchObject({ projectId: 'view-1', projectTitle: '歩留まり改善' });
  });
});

describe('シナリオ5：名前がなく、候補が複数あるとき', () => {
  it('選択もURLの案件もなければ、対象を決めない（null・聞き返す）', () => {
    expect(pickProject('目的に品質指標を追加して', ALL, null, null)).toBeNull();
  });

  it('requestStage4 は、案件を決めずに、どの施策か聞き返す（提案を作らない）', async () => {
    const r = await requestStage4(baseArgs({ text: 'KPI「商談数」の目標値を30件に変更して' }));
    expect(r).toEqual({ kind: 'message', text: 'どの施策の実行計画書か教えてください（施策の名前を含めて指示してください）。' });
  });

  it.failing('[既知の不具合] 選択中の案件（閲覧中）があると、名前のない変更指示は、確認せずに閲覧中の案件を選ぶ（仕様と異なる可能性）', () => {
    // 期待：対象が一意に決まらないので null（聞き返す）。現状：選択中の閲覧案件に黙って決まる。
    // 既存の stage4Client.test.ts「画面の選択IDを、同名施策のURLコンテキストより優先する」は、この挙動を前提にしている。
    expect(pickProject('目的に品質指標を追加して', ALL, 'view-1', null)).toBeNull();
  });
});

describe('シナリオ1・2：相談していた本人の担当案件を、名前なしで指す変更', () => {
  it.failing('[既知の不具合] 「先ほどの」と指す変更指示で、閲覧中の案件（view-1）が選ばれる。本人の担当（own-1）ではない', async () => {
    // 期待：相談で話題にした本人の担当案件（own-1）。現状：解決器は本人の担当（ownerUserId）を入力に持たず、閲覧中の案件を選ぶ。
    const r = await requestStage4(baseArgs({
      text: '先ほどのKPI「商談数」の目標値を30件に変更して',
      selectedProjectId: 'view-1',
    }));
    expect(r.kind).toBe('proposal');
    if (r.kind !== 'proposal') return;
    expect(r.proposal.projectId).toBe('own-1');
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
  it('承認の判定（対象・画面・企業）は、選択中の案件を入力に持たない（選択の変更で破棄も変更もしない）', () => {
    const proposal = {
      kind: 'stage5.kr', pathname: '/execution', companyId: 'company-1', strategyId: 'strategy-1',
      projectId: 'own-1', departmentName: '営業部', projectTitle: '新規商談の創出', krId: 'kr-1', krLabel: '商談数', unit: '件',
      asOf: '2027-03', value: 5, beforeKey: '|', beforeValue: null, beforeAsOf: null,
    } as unknown as OperationProposal;
    // 画面が同じ（画面・企業・戦略が変わらない）なら、選択が Y に変わっても破棄しない
    expect(proposalBlockReason(proposal, { companyId: 'company-1', strategyId: 'strategy-1', pathname: '/execution', dirty: false })).toBeNull();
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
