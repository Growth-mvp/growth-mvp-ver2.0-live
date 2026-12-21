export type IssueAnalysisRow = Record<string, unknown> & { id: string };
export type IssueEdits = Record<string, Record<string, unknown>>;

export function isIssueAnalysisScopeCurrent(
  expected: { companyId: string | null; strategyId: string | null; userId: string | undefined; runId: number },
  current: { companyId: string | null; strategyId: string | null; userId: string | undefined; runId: number }
): boolean {
  return expected.companyId === current.companyId && expected.strategyId === current.strategyId && expected.userId === current.userId && expected.runId === current.runId;
}

export function hasIssueEditDiff(issue: IssueAnalysisRow, edits: IssueEdits[string] | undefined): boolean {
  return Object.entries(edits ?? {}).some(([field, value]) => value !== issue[field]);
}

/** Latest AI rows replace untouched rows; edited rows keep their stable identity and field overrides. */
export function mergeReanalyzedIssues(
  previous: IssueAnalysisRow[],
  next: IssueAnalysisRow[],
  edits: IssueEdits,
  limit = 5
): IssueAnalysisRow[] {
  const protectedRows = previous.filter((issue) => hasIssueEditDiff(issue, edits[issue.id]));
  const protectedIds = new Set(protectedRows.map((issue) => issue.id));
  const refreshedProtected = protectedRows.map((oldIssue) => next.find((issue) => issue.id === oldIssue.id) ?? oldIssue);
  const freshRows = next.filter((issue) => !protectedIds.has(issue.id));
  return [...refreshedProtected, ...freshRows.slice(0, Math.max(0, limit - refreshedProtected.length))].slice(0, limit);
}

export function applyIssueEdits(issue: IssueAnalysisRow, edits: IssueEdits[string] | undefined): IssueAnalysisRow {
  return { ...issue, ...(edits ?? {}) };
}
