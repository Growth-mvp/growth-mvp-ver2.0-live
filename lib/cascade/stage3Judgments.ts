import { planBasisKey, type WorkspaceState } from './stage3StrategyBook';
import { MAX_CANDIDATES, type AdjustmentCandidate } from './stage3Adjustment';

/** 未判断の候補だけを不採用にする判断の一覧。判断済みの候補は変えない */
export function rejectUndecidedCandidates(
  candidates: ReadonlyArray<{ id: string }>,
  decisions: Record<string, string | undefined>,
): Record<string, 'rejected'> {
  const picks: Record<string, 'rejected'> = {};
  for (const c of candidates) {
    if (!decisions[c.id]) picks[c.id] = 'rejected';
  }
  return picks;
}

/** 再検証の結果のうち、未判断のものだけを不採用にする判断の一覧（具体的な対応策の無い指摘も含む）。判断済みは変えない */
export function rejectUndecidedVerifications(
  candidates: ReadonlyArray<IssueCandidate>,
  decisions: VerificationDecisions | undefined,
): VerificationDecisions {
  const picks: VerificationDecisions = {};
  for (const c of candidates) {
    const key = verificationIssueKey(c);
    if (!decisions?.[key] && !(key in picks)) picks[key] = 'rejected';
  }
  return picks;
}

export type JudgmentCounts = {
  total: number;
  adopted: number;
  deferred: number;
  rejected: number;
  undecided: number;
};

export type JudgmentSummary = {
  appliedItems: number;
  projects: JudgmentCounts;
  adjustments: JudgmentCounts;
  /** 確定の前に判断が必要な件数（部門間調整の未判断）。新規プロジェクトの未選択は確定時に保留になる。 */
  blockers: number;
};

/**
 * 新規プロジェクト候補と部門間調整候補を、それぞれ1回ずつ数える。
 * 同じ候補は1つの判断（採用・保留・不採用・未判断）にだけ入る。項目の数（反映）は別に数える。
 */
export function judgmentSummaryOf(state: WorkspaceState): JudgmentSummary {
  const projects = countOf(
    state.projectSelections.map((p) => p.decision),
    { applied: 'adopted', deferred: 'deferred', discarded: 'rejected', pending: 'undecided' },
  );
  const adjustmentIds = (state.analysis?.candidates ?? []).map((c) => c.id);
  const adjustments = countOf(
    adjustmentIds.map((id) => state.candidateDecisions[id] ?? 'pending'),
    { adopted: 'adopted', deferred: 'deferred', rejected: 'rejected', pending: 'undecided' },
  );
  return {
    appliedItems: state.selections.filter((s) => s.decision === 'applied').length,
    projects,
    adjustments,
    blockers: adjustments.undecided,
  };
}

function countOf(values: string[], names: Record<string, keyof Omit<JudgmentCounts, 'total'>>): JudgmentCounts {
  const counts: JudgmentCounts = { total: values.length, adopted: 0, deferred: 0, rejected: 0, undecided: 0 };
  for (const v of values) {
    const key = names[v];
    if (key) counts[key] += 1;
  }
  return counts;
}

/** 確定ボタンを押せない理由（押せるなら null）。 */
export function judgmentBlockerOf(summary: JudgmentSummary): string | null {
  if (summary.blockers === 0) return null;
  return `部門間調整の判断が${summary.blockers}件残っています。採用・保留・不採用のいずれかを選んでください。`;
}

/** 2部門以上では、部門間調整を分析してから確定する。1部門なら分析は不要。分析済みで候補0件なら確定できる。分析の後に計画が変わった分析は旧版として再分析を求める。 */
export function analysisBlockerOf(departmentCount: number, analysis: { outdated?: boolean } | null): string | null {
  if (departmentCount < 2) return null;
  if (!analysis) return '部門間の調整がまだ分析されていません。「部門間の調整」で計画案を分析してから、確定してください。';
  if (analysis.outdated === false) return null;
  return '分析の後に戦略書やプロジェクトが変わった可能性があります。「部門間の調整」で計画案を分析し直してから、確定してください。';
}

/** 再検証で重大な問題として提示してよい候補の種類。改善余地や協働の提案は、確定を止める問題ではないため含めない */
const CRITICAL_VERIFICATION_KINDS: ReadonlyArray<string> = ['duplicate', 'inconsistency', 'financial_mismatch'];

type IssueCandidate = { kind: string; planRefs: ReadonlyArray<{ departmentKey: string; projectId: string }>; summary: string };

export type VerificationDecisions = Record<string, 'adopted' | 'rejected'>;

/** 同じ論点かを判断する鍵。AIの言い回しや候補番号ではなく、論点の種類と対象の計画で決める */
export function verificationIssueKey(c: IssueCandidate): string {
  const refs = [...new Set(c.planRefs.map((r) => `${r.departmentKey}/${r.projectId}`))].sort();
  return `${c.kind}|${refs.join(',')}`;
}

/** 採否の判断を求める候補か。対象の計画と内容があるものだけ、採用・不採用を選ぶ（確認のみの候補は確定を止めない） */
export function verificationActionable(c: { planRefs: ReadonlyArray<unknown>; summary: string }): boolean {
  return c.planRefs.length > 0 && c.summary.trim() !== '';
}

export function verificationUndecidedCount(
  verification: { candidates: ReadonlyArray<IssueCandidate> } | null,
  decisions: VerificationDecisions | undefined,
): number {
  if (!verification) return 0;
  return verification.candidates.filter((c) => verificationActionable(c) && !decisions?.[verificationIssueKey(c)]).length;
}

export type VerificationBlock = {
  code: 'verification_required' | 'verification_outdated' | 'verification_undecided';
  message: string;
};

/** 確定の前に、再検証が今の計画に対して有効で、候補すべてに採否があるか（サーバーとクライアントで同じ判定） */
export function verificationBlockerOf(args: {
  departmentCount: number;
  verification: { basisKey: string; candidates: ReadonlyArray<IssueCandidate> } | null;
  basisKey: string;
  decisions: VerificationDecisions | undefined;
}): VerificationBlock | null {
  if (args.departmentCount < 2) return null;
  if (!args.verification) {
    return { code: 'verification_required', message: '調整後の計画の再検証がまだです。確定する前に、再検証してください。' };
  }
  if (args.verification.basisKey !== args.basisKey) {
    return { code: 'verification_outdated', message: '採用・編集の後に計画が変わったため、再検証の結果が古くなっています。確定する前に、再検証してください。' };
  }
  const undecided = verificationUndecidedCount(args.verification, args.decisions);
  if (undecided > 0) {
    return {
      code: 'verification_undecided',
      message: `再検証で見つかった重複・不整合の候補が${undecided}件あります。採用するか、採用しないかを選んでから確定してください。`,
    };
  }
  return null;
}

export function nextAnalysisCandidateId(ids: ReadonlyArray<string>): string {
  const max = ids.reduce((m, id) => Math.max(m, Number(id.replace(/^adj-/, '')) || 0), 0);
  return `adj-${max + 1}`;
}

/**
 * 再検証の候補に採否をつける。採用は、部門間調整の候補に加えて、既存の調整案・変更案の作成に乗せる。
 * 不採用は判断だけを残す（正式データは変えない）。候補の数が上限のときは null（採用できない）。
 */
export function decideVerificationCandidate(
  state: WorkspaceState,
  candidate: AdjustmentCandidate,
  decision: 'adopted' | 'rejected',
): WorkspaceState | null {
  const key = verificationIssueKey(candidate);
  const withDecision: WorkspaceState = {
    ...state,
    verificationDecisions: { ...(state.verificationDecisions ?? {}), [key]: decision },
  };
  if (decision === 'rejected' || !state.analysis) return withDecision;
  const current = state.analysis.candidates;
  if (current.some((c) => verificationIssueKey(c) === key)) return withDecision;
  if (current.length >= MAX_CANDIDATES) return null;
  const id = nextAnalysisCandidateId(current.map((c) => c.id));
  return {
    ...withDecision,
    analysis: { ...state.analysis, candidates: [...current, { ...candidate, id }] },
    candidateDecisions: { ...state.candidateDecisions, [id]: 'adopted' },
  };
}

/**
 * 再検証で新たに見つかった候補のうち、提示するものだけを残す。
 * 既に採否を判断した論点は判断を尊重して再び出さず、同じ回答内の重複は1件にする。
 */
export function freshVerificationCandidates<C extends IssueCandidate>(
  candidates: ReadonlyArray<C>,
  decisions: VerificationDecisions | undefined,
): { fresh: C[]; alreadyJudged: number } {
  const seen = new Set<string>();
  const fresh: C[] = [];
  let alreadyJudged = 0;
  for (const c of candidates) {
    const key = verificationIssueKey(c);
    if (decisions?.[key]) {
      alreadyJudged += 1;
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(c);
  }
  return { fresh, alreadyJudged };
}

/** 再検証の候補のうち、重大な問題として提示してよいものか */
export function isCriticalVerificationCandidate(c: { kind: string }): boolean {
  return CRITICAL_VERIFICATION_KINDS.includes(c.kind);
}

/** 分析の後に、確定前の計画の内容が実際に変わったときだけ、分析を旧版にする。採否・話し合い・未採用の候補の追加は旧版にしない */
export function markAnalysisOutdatedIfPlanChanged(before: WorkspaceState, next: WorkspaceState): WorkspaceState {
  if (!next.analysis || planBasisKey(before) === planBasisKey(next)) return next;
  return { ...next, analysis: { ...next.analysis, outdated: true } };
}

/**
 * 再分析の候補に、前回の判断・調整案・話し合いを写す。同じ論点（種類と対象の計画）の候補だけを引き継ぎ、
 * 新しく見つかった論点、対象が変わった論点は判断を求める（判断の記録はIDでなく論点で結ぶ）。
 */
export function carryJudgmentsToCandidates(
  prior: WorkspaceState,
  next: ReadonlyArray<IssueCandidate & { id: string }>,
): Pick<WorkspaceState, 'candidateDecisions' | 'adjustmentProposals' | 'dialogue'> {
  const nextIdByKey = new Map<string, string>();
  for (const c of next) {
    const key = verificationIssueKey(c);
    if (!nextIdByKey.has(key)) nextIdByKey.set(key, c.id);
  }
  const idMap = new Map<string, string>();
  for (const c of prior.analysis?.candidates ?? []) {
    const to = nextIdByKey.get(verificationIssueKey(c));
    if (to && !idMap.has(c.id)) idMap.set(c.id, to);
  }
  const candidateDecisions: WorkspaceState['candidateDecisions'] = {};
  for (const [id, decision] of Object.entries(prior.candidateDecisions)) {
    const to = idMap.get(id);
    if (to) candidateDecisions[to] = decision;
  }
  return {
    candidateDecisions,
    adjustmentProposals: prior.adjustmentProposals.flatMap((p) => {
      const to = idMap.get(p.candidateId);
      return to ? [{ ...p, candidateId: to }] : [];
    }),
    dialogue: prior.dialogue.flatMap((t) => {
      const to = idMap.get(t.candidateId);
      return to ? [{ ...t, candidateId: to }] : [];
    }),
  };
}
