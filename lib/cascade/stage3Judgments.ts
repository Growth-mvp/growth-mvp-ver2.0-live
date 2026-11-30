import { planBasisKey, type WorkspaceState } from './stage3StrategyBook';
import { MAX_CANDIDATES, type AdjustmentCandidate } from './stage3Adjustment';
import { touchesScope } from './stage3DepartmentScope';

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
    if (!verificationDecisionOf(c, decisions) && !(key in picks)) picks[key] = 'rejected';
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
/** 判断の件数。scope を渡すと、今回の確定対象の部門に関係する作業だけを数える（対象外の作業は確定の条件にも記録にもしない） */
export function judgmentSummaryOf(state: WorkspaceState, scope?: ReadonlySet<string>): JudgmentSummary {
  const projects = countOf(
    state.projectSelections.filter((p) => !scope || scope.has(p.departmentKey)).map((p) => p.decision),
    { applied: 'adopted', deferred: 'deferred', discarded: 'rejected', pending: 'undecided' },
  );
  const adjustmentIds = (state.analysis?.candidates ?? [])
    .filter((c) => !scope || touchesScope(c.departments, scope))
    .map((c) => c.id);
  const adjustments = countOf(
    adjustmentIds.map((id) => state.candidateDecisions[id] ?? 'pending'),
    { adopted: 'adopted', deferred: 'deferred', rejected: 'rejected', pending: 'undecided' },
  );
  return {
    appliedItems: state.selections.filter((s) => s.decision === 'applied' && (!scope || scope.has(s.departmentKey))).length,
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

type IssueCandidate = {
  kind: string;
  title?: string;
  planRefs: ReadonlyArray<{ departmentKey: string; projectId: string }>;
  summary: string;
};

export type VerificationDecisions = Record<string, 'adopted' | 'rejected'>;

const plansOf = (c: IssueCandidate) => [...new Set(c.planRefs.map((r) => `${r.departmentKey}/${r.projectId}`))].sort().join(',');

/* 文の表記のゆれ（空白・句読点・全角半角）を除いて比べる */
const normalizedText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[s、。・「」『』（）()［］[]:：;；,，.．!！?？-ー]/g, '');
const bigramsOf = (s: string) => {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
};
function similarityOf(a: string, b: string): number {
  if (a === b) return 1;
  const x = bigramsOf(a);
  const y = bigramsOf(b);
  if (x.size === 0 || y.size === 0) return 0;
  let common = 0;
  for (const g of x) if (y.has(g)) common += 1;
  return common / (x.size + y.size - common);
}

/** 同じ論点かを判断する鍵。論点の種類・対象の計画・問題の内容（見出し）で決める。同じ計画の別の問題は別の論点 */
export function verificationIssueKey(c: IssueCandidate): string {
  return `${c.kind}|${plansOf(c)}|${normalizedText(c.title ?? c.summary).slice(0, 60)}`;
}

/** 以前の版の鍵（種類と対象の計画だけ）。以前に保存された判断を、表示と確定の条件で読むために使う */
function legacyVerificationIssueKey(c: IssueCandidate): string {
  return `${c.kind}|${plansOf(c)}`;
}

/** 候補の判断。新しい鍵で無ければ、以前の版の鍵で読む */
export function verificationDecisionOf(c: IssueCandidate, decisions: VerificationDecisions | undefined): 'adopted' | 'rejected' | undefined {
  return decisions?.[verificationIssueKey(c)] ?? decisions?.[legacyVerificationIssueKey(c)];
}

/** 同じ論点とみなす（種類と対象の計画が同じで、内容が同じか、言い回しだけが違う）。異なる問題は同じとしない */
export function sameVerificationIssue(a: IssueCandidate, b: IssueCandidate): boolean {
  if (a.kind !== b.kind || plansOf(a) !== plansOf(b)) return false;
  const ta = normalizedText(a.title ?? a.summary);
  const tb = normalizedText(b.title ?? b.summary);
  const [shorter, longer] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (shorter.length >= 4 && longer.includes(shorter)) return true;
  return similarityOf(ta, tb) >= 0.6;
}

/** 採否の判断を求める候補か。対象の計画と内容があるものだけ、採用・不採用を選ぶ（確認のみの候補は確定を止めない） */
export function verificationActionable(c: { planRefs: ReadonlyArray<unknown>; summary: string }): boolean {
  return c.planRefs.length > 0 && c.summary.trim() !== '';
}

export function verificationUndecidedCount(
  verification: { candidates: ReadonlyArray<IssueCandidate> } | null,
  decisions: VerificationDecisions | undefined,
  scope?: ReadonlySet<string>,
): number {
  if (!verification) return 0;
  return verification.candidates.filter(
    (c) => verificationActionable(c) && (!scope || touchesScope(c.planRefs, scope)) && !verificationDecisionOf(c, decisions),
  ).length;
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
  /** 今回の確定対象の部門。対象外の部門だけに関係する候補の判断は、今回の確定の条件にしない */
  scope?: ReadonlySet<string>;
}): VerificationBlock | null {
  if (args.departmentCount < 2) return null;
  if (!args.verification) {
    return { code: 'verification_required', message: '調整後の計画の再検証がまだです。確定する前に、再検証してください。' };
  }
  if (args.verification.basisKey !== args.basisKey) {
    return { code: 'verification_outdated', message: '採用・編集の後に計画が変わったため、再検証の結果が古くなっています。確定する前に、再検証してください。' };
  }
  const undecided = verificationUndecidedCount(args.verification, args.decisions, args.scope);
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
  previous: ReadonlyArray<IssueCandidate> = [],
): { fresh: C[]; alreadyJudged: number } {
  const fresh: C[] = [];
  let alreadyJudged = 0;
  for (const c of candidates) {
    // 判断済みの論点、既に提示した論点、同じ回答の中で既に入れた論点（言い回しだけ違う再提示を含む）は、もう一度出さない
    if (verificationDecisionOf(c, decisions) || previous.some((p) => sameVerificationIssue(p, c))) {
      alreadyJudged += 1;
      continue;
    }
    if (fresh.some((f) => sameVerificationIssue(f, c))) continue;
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
  const idMap = new Map<string, string>();
  const taken = new Set<string>();
  for (const c of prior.analysis?.candidates ?? []) {
    const match = next.find((n) => !taken.has(n.id) && sameVerificationIssue(c, n));
    if (match && !idMap.has(c.id)) {
      idMap.set(c.id, match.id);
      taken.add(match.id);
    }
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
