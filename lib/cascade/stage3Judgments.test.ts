import {
  analysisBlockerOf,
  carryJudgmentsToCandidates,
  decideVerificationCandidate,
  freshVerificationCandidates,
  judgmentBlockerOf,
  judgmentSummaryOf,
  markAnalysisOutdatedIfPlanChanged,
  rejectUndecidedCandidates,
  rejectUndecidedVerifications,
  verificationBlockerOf,
  isCriticalVerificationCandidate,
  verificationIssueKey,
  sameVerificationIssue,
} from './stage3Judgments';
import { emptyWorkspaceState, type WorkspaceState } from './stage3StrategyBook';

const project = (candidateId: string, decision: 'pending' | 'applied' | 'discarded' | 'deferred') => ({
  departmentKey: 'id:d-sales',
  departmentName: '営業部',
  candidateId,
  title: `候補${candidateId}`,
  decision,
});

const adjustment = (id: string) => ({ id }) as unknown as NonNullable<WorkspaceState['analysis']>['candidates'][number];

describe('judgmentSummaryOf（判断件数の集計）', () => {
  it('新規プロジェクトの不採用と未判断は、別々の候補として1回ずつ数える（二重に数えない）', () => {
    const state: WorkspaceState = {
      ...emptyWorkspaceState(),
      projectSelections: [
        ...Array.from({ length: 5 }, (_, i) => project(`np-0000000${i}`, 'discarded')),
        ...Array.from({ length: 5 }, (_, i) => project(`np-1111111${i}`, 'pending')),
      ],
    };
    const summary = judgmentSummaryOf(state);
    expect(summary.projects).toEqual({ total: 10, adopted: 0, deferred: 0, rejected: 5, undecided: 5 });
    expect(summary.projects.adopted + summary.projects.deferred + summary.projects.rejected + summary.projects.undecided).toBe(summary.projects.total);
  });

  it('確定を止めるのは部門間調整の未判断だけで、新規プロジェクトの未選択は保留として確定できる', () => {
    const state: WorkspaceState = {
      ...emptyWorkspaceState(),
      projectSelections: [project('np-00000001', 'pending'), project('np-00000002', 'applied')],
      analysis: {
        draftId: null,
        draftVersion: null,
        createdAt: '2026-11-12T00:00:00.000Z',
        candidates: [adjustment('adj-1'), adjustment('adj-2')],
        rejectedCandidates: 0,
        rejectedReferences: 0,
      },
      candidateDecisions: { 'adj-1': 'adopted' },
    };
    const summary = judgmentSummaryOf(state);
    expect(summary.adjustments).toEqual({ total: 2, adopted: 1, deferred: 0, rejected: 0, undecided: 1 });
    expect(summary.blockers).toBe(1);
    expect(judgmentBlockerOf(summary)).toBe('部門間調整の判断が1件残っています。採用・保留・不採用のいずれかを選んでください。');
  });

  it('未判断が無ければ、確定を止める理由は無い', () => {
    const state: WorkspaceState = {
      ...emptyWorkspaceState(),
      projectSelections: [project('np-00000001', 'applied')],
      selections: [
        { departmentKey: 'id:d-sales', departmentName: '営業部', item: 'mission', proposed: { mission: 'x' }, base: { mission: 'y' }, decision: 'applied' },
      ],
    };
    const summary = judgmentSummaryOf(state);
    expect(summary.appliedItems).toBe(1);
    expect(summary.blockers).toBe(0);
    expect(judgmentBlockerOf(summary)).toBeNull();
  });
});

describe('analysisBlockerOf（確定の前に、分析が今の計画に対して有効か）', () => {
  it('1部門なら分析は不要', () => {
    expect(analysisBlockerOf(1, null)).toBeNull();
  });

  it('2部門以上で分析が無い場合は確定できない', () => {
    expect(analysisBlockerOf(2, null)).toMatch(/まだ分析されていません/);
  });

  it('分析が今の計画に対して有効なら確定できる', () => {
    expect(analysisBlockerOf(2, { outdated: false })).toBeNull();
  });

  it('分析の後に計画が変わった分析は旧版として確定できない', () => {
    expect(analysisBlockerOf(2, { outdated: true })).toMatch(/分析し直し/);
  });

  it('旧形式の分析（鮮度の印がない）は、既存データでも再分析するまで確定できない', () => {
    expect(analysisBlockerOf(2, {})).toMatch(/分析し直し/);
  });
});

const verifyCandidate = (id: string, deptKeys: [string, string], projectIds: [string, string], summary = '同じ顧客に二つの部門が別の施策を当てている') =>
  ({
    id,
    kind: 'duplicate',
    title: `重複の候補${id}`,
    summary,
    dialogueTopics: [],
    departments: deptKeys.map((k) => ({ departmentKey: k, name: k })),
    planRefs: deptKeys.map((k, i) => ({ departmentKey: k, projectId: projectIds[i], departmentName: k, projectTitle: `計画${i}` })),
  }) as unknown as NonNullable<WorkspaceState['analysis']>['candidates'][number];

describe('再検証の候補の確定条件（課題 検証の採否）', () => {
  const first = verifyCandidate('adj-1', ['id:d-a', 'id:d-b'], ['id:p-1', 'id:p-2']);
  const second = verifyCandidate('adj-2', ['id:d-a', 'id:d-c'], ['id:p-3', 'id:p-4']);
  const verification = { basisKey: 'k1', candidates: [first, second] };

  it('判断が残っている候補があれば確定を止め、全部を不採用にすれば確定できる', () => {
    expect(verificationBlockerOf({ departmentCount: 2, verification, basisKey: 'k1', decisions: {} })?.code).toBe('verification_undecided');
    const rejectedAll = { [verificationIssueKey(first)]: 'rejected' as const, [verificationIssueKey(second)]: 'rejected' as const };
    expect(verificationBlockerOf({ departmentCount: 2, verification, basisKey: 'k1', decisions: rejectedAll })).toBeNull();
  });

  it('再検証が無い・計画が変わった・古い結果は、確定前の再検証を求める', () => {
    expect(verificationBlockerOf({ departmentCount: 2, verification: null, basisKey: 'k1', decisions: {} })?.code).toBe('verification_required');
    expect(verificationBlockerOf({ departmentCount: 2, verification, basisKey: 'k2', decisions: {} })?.code).toBe('verification_outdated');
  });

  it('1部門の会社は、再検証を求めない', () => {
    expect(verificationBlockerOf({ departmentCount: 1, verification: null, basisKey: 'k1', decisions: {} })).toBeNull();
  });

  it('同じ計画・同じ種類でも、内容が違えば別の論点として鍵が分かれる', () => {
    const titled = { ...first, title: '顧客の重複' };
    const other = { ...first, title: 'KPIの矛盾' };
    expect(verificationIssueKey(other)).not.toBe(verificationIssueKey(titled));
  });

  it('言い回しだけが違う同じ論点は、同じ論点とみなす', () => {
    const titled = { ...first, title: '顧客の重複' };
    const renamed = { ...first, id: 'adj-7', title: '顧客の重複について', summary: '別の書き方の要約' };
    expect(sameVerificationIssue(titled, renamed)).toBe(true);
    expect(sameVerificationIssue(titled, { ...first, title: 'KPIの矛盾' })).toBe(false);
  });

  it('不採用は判断だけを残し、採用は部門間調整の候補に加える（候補番号は重ならない）', () => {
    const base = emptyWorkspaceState();
    const analysis = {
      draftId: 'draft-1',
      draftVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      candidates: [verifyCandidate('adj-1', ['id:d-x', 'id:d-y'], ['id:p-9', 'id:p-8'])],
      rejectedCandidates: 0,
      rejectedReferences: 0,
    };
    const withAnalysis = { ...base, analysis } as WorkspaceState;

    const rejected = decideVerificationCandidate(withAnalysis, first, 'rejected');
    expect(rejected?.analysis?.candidates).toHaveLength(1);
    expect(rejected?.verificationDecisions?.[verificationIssueKey(first)]).toBe('rejected');

    const adopted = decideVerificationCandidate(withAnalysis, first, 'adopted');
    expect(adopted?.analysis?.candidates.map((c) => c.id)).toEqual(['adj-1', 'adj-2']);
    expect(adopted?.candidateDecisions['adj-2']).toBe('adopted');
    const again = decideVerificationCandidate(adopted as WorkspaceState, first, 'adopted');
    expect(again?.analysis?.candidates).toHaveLength(2);
  });

  it('候補が上限に達していれば、採用はできない', () => {
    const full = Array.from({ length: 8 }, (_, i) => ({ ...first, id: `adj-${i + 1}`, planRefs: [{ ...first.planRefs[0], projectId: `id:z-${i}` }] }));
    const state = { ...emptyWorkspaceState(), analysis: { draftId: null, draftVersion: null, createdAt: '2026-01-01T00:00:00.000Z', candidates: full, rejectedCandidates: 0, rejectedReferences: 0 } } as WorkspaceState;
    expect(decideVerificationCandidate(state, second, 'adopted')).toBeNull();
  });
});

describe('再検証の繰り返し防止', () => {
  const a = { kind: 'duplicate', planRefs: [{ departmentKey: 'id:d-a', projectId: 'id:p-1' }, { departmentKey: 'id:d-b', projectId: 'id:p-2' }], summary: 's' };
  const sameIssueLaterWording = { ...a, summary: '言い換え', planRefs: [{ departmentKey: 'id:d-b', projectId: 'id:p-2' }, { departmentKey: 'id:d-a', projectId: 'id:p-1' }] };
  const other = { kind: 'inconsistency', planRefs: [{ departmentKey: 'id:d-c', projectId: 'id:p-3' }], summary: 'x' };

  it('判断済みの論点は判断を尊重して再び出さず、新しい論点だけを残す', () => {
    const decisions = { [verificationIssueKey(a)]: 'rejected' as const };
    const result = freshVerificationCandidates([a, other], decisions);
    expect(result.fresh.map((c) => c.kind)).toEqual(['inconsistency']);
    expect(result.alreadyJudged).toBe(1);
  });

  it('同じ回答の中で同じ論点が言い回しを変えて二度出ても、1件にまとめる', () => {
    const titledA = { ...a, title: '顧客の重複' };
    const laterWording = { ...sameIssueLaterWording, title: '顧客の重複について' };
    const result = freshVerificationCandidates([titledA, laterWording], undefined);
    expect(result.fresh).toHaveLength(1);
  });

  it('同じ計画で内容の違う問題は、同じ回答の中でも両方残す', () => {
    const result = freshVerificationCandidates(
      [
        { ...a, title: '顧客の重複' },
        { ...a, title: 'KPIの矛盾' },
      ],
      undefined,
    );
    expect(result.fresh).toHaveLength(2);
  });

  it('再検証で提示するのは、重大な重複・不整合・財務の不整合だけ（改善余地や協働の提案は出さない）', () => {
    expect(isCriticalVerificationCandidate({ kind: 'duplicate' })).toBe(true);
    expect(isCriticalVerificationCandidate({ kind: 'inconsistency' })).toBe(true);
    expect(isCriticalVerificationCandidate({ kind: 'financial_mismatch' })).toBe(true);
    expect(isCriticalVerificationCandidate({ kind: 'collaboration' })).toBe(false);
  });
});

describe('再分析の判断の引き継ぎ（論点で結ぶ）', () => {
  const cand = (id: string, projectId: string, kind = 'duplicate') => ({
    id,
    kind,
    summary: '重なり',
    planRefs: [{ departmentKey: 'id:d-sales', projectId }, { departmentKey: 'id:d-mkt', projectId: 'id:p-2' }],
  });

  it('同じ論点の候補は、IDが変わっても判断・調整案・話し合いを引き継ぐ', () => {
    const prior: WorkspaceState = {
      ...emptyWorkspaceState(),
      analysis: { draftId: null, draftVersion: null, createdAt: 'x', candidates: [cand('adj-1', 'id:p-1')] as never, rejectedCandidates: 0, rejectedReferences: 0 },
      candidateDecisions: { 'adj-1': 'adopted' },
      adjustmentProposals: [{ candidateId: 'adj-1', proposal: '案', changes: [] }],
      dialogue: [{ candidateId: 'adj-1', topic: '担当', result: '営業が担当' }],
    };
    const carried = carryJudgmentsToCandidates(prior, [cand('adj-3', 'id:p-9'), cand('adj-2', 'id:p-1')]);
    expect(carried.candidateDecisions).toEqual({ 'adj-2': 'adopted' });
    expect(carried.adjustmentProposals).toEqual([{ candidateId: 'adj-2', proposal: '案', changes: [] }]);
    expect(carried.dialogue).toEqual([{ candidateId: 'adj-2', topic: '担当', result: '営業が担当' }]);
  });

  it('対象の計画が変わった論点は引き継がず、判断を求め直す', () => {
    const prior: WorkspaceState = {
      ...emptyWorkspaceState(),
      analysis: { draftId: null, draftVersion: null, createdAt: 'x', candidates: [cand('adj-1', 'id:p-1')] as never, rejectedCandidates: 0, rejectedReferences: 0 },
      candidateDecisions: { 'adj-1': 'rejected' },
    };
    const carried = carryJudgmentsToCandidates(prior, [cand('adj-1', 'id:p-7')]);
    expect(carried.candidateDecisions).toEqual({});
  });
});

describe('分析の旧版判定（確定前の計画の内容が実際に変わったときだけ）', () => {
  const analysis = { draftId: null, draftVersion: null, createdAt: 'x', candidates: [], rejectedCandidates: 0, rejectedReferences: 0, outdated: false };
  const base: WorkspaceState = { ...emptyWorkspaceState(), analysis };
  const applied = {
    departmentKey: 'id:d-sales',
    departmentName: '営業部',
    item: 'mission' as const,
    proposed: { mission: '新しい使命' },
    base: { mission: '古い使命' },
    decision: 'applied' as const,
  };

  it('採否・話し合い・未採用の候補の追加では旧版にしない', () => {
    const decided: WorkspaceState = { ...base, candidateDecisions: { 'adj-1': 'rejected' }, dialogue: [{ candidateId: 'adj-1', topic: 't', result: 'r' }] };
    expect(markAnalysisOutdatedIfPlanChanged(base, decided).analysis?.outdated).toBe(false);
  });

  it('確定前の計画の内容が変われば旧版にする', () => {
    const edited: WorkspaceState = { ...base, selections: [applied] };
    expect(markAnalysisOutdatedIfPlanChanged(base, edited).analysis?.outdated).toBe(true);
  });

  it('分析がなければ何もしない', () => {
    const none: WorkspaceState = { ...emptyWorkspaceState(), selections: [applied] };
    expect(markAnalysisOutdatedIfPlanChanged(emptyWorkspaceState(), none).analysis).toBeNull();
  });
});

describe('一括不採用（未判断だけを不採用にする）', () => {
  it('調整候補：未判断だけを不採用にし、判断済みは変えない', () => {
    const picks = rejectUndecidedCandidates([{ id: 'adj-1' }, { id: 'adj-2' }, { id: 'adj-3' }], { 'adj-1': 'adopted', 'adj-2': 'deferred' });
    expect(picks).toEqual({ 'adj-3': 'rejected' });
  });

  it('再検証の結果：未判断（問題提起のみを含む）だけを不採用にし、判断済みは変えない', () => {
    const a = { kind: 'duplicate', planRefs: [{ departmentKey: 'id:d-sales', projectId: 'id:p-1' }], summary: '重なり' };
    const b = { kind: 'inconsistency', planRefs: [{ departmentKey: 'id:d-mkt', projectId: 'id:p-2' }], summary: 'ずれ' };
    const decided = { [verificationIssueKey(a)]: 'adopted' as const };
    const picks = rejectUndecidedVerifications([a, b], decided);
    expect(picks).toEqual({ [verificationIssueKey(b)]: 'rejected' });
  });

  it('未判断が無ければ、何も変えない', () => {
    expect(rejectUndecidedCandidates([{ id: 'adj-1' }], { 'adj-1': 'rejected' })).toEqual({});
  });
});
