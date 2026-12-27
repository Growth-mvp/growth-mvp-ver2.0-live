export type IssueAnalysisRow = Record<string, unknown> & { id: string };
export type IssueEdits = Record<string, Record<string, unknown>>;
export type IssueEditBases = Record<string, IssueAnalysisRow>;

export const EDITED_ISSUE_ORIGIN = '経営者による編集（AI分析の結果ではない・参考）';

/** 経営者が編集した課題の内容だけを取り出す。AI原本は含めない。 */
export function editedIssueNotes(swotSuggestions: { issueEdits?: unknown } | null | undefined, max = 5) {
  const edits = (swotSuggestions?.issueEdits ?? {}) as IssueEdits;
  return Object.entries(edits)
    .map(([id, value]) => {
      const fields = Object.entries(value ?? {})
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')
        .slice(0, 8)
        .map(([key, text]) => [key, text.slice(0, 300)] as const);
      return fields.length ? { id: id.slice(0, 100), origin: EDITED_ISSUE_ORIGIN, edits: Object.fromEntries(fields) } : null;
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .slice(0, max);
}

export type ExternalAnalysisScope = {
  companyId: string | null;
  companyName?: string;
  industry?: string;
  location?: string;
  customerSegment?: string;
  businessContent?: string;
  businessSegments?: unknown;
  businessPortfolio?: unknown;
};

export function externalAnalysisFingerprintOf(scope: ExternalAnalysisScope): string {
  return JSON.stringify({
    companyId: scope.companyId,
    companyName: scope.companyName ?? '',
    industry: scope.industry ?? '',
    location: scope.location ?? '',
    customerSegment: scope.customerSegment ?? '',
    businessContent: scope.businessContent ?? '',
    businessSegments: scope.businessSegments ?? [],
    businessPortfolio: scope.businessPortfolio ?? null,
  });
}

export function issueAnalysisFingerprintOf(input: Record<string, unknown>): string {
  return JSON.stringify(input);
}

export function isExternalAnalysisCurrent(scope: ExternalAnalysisScope, storedFingerprint: string | undefined): boolean {
  return Boolean(storedFingerprint) && storedFingerprint === externalAnalysisFingerprintOf(scope);
}

export function isIssueAnalysisScopeCurrent(
  expected: { companyId: string | null; strategyId: string | null; userId: string | undefined; runId: number },
  current: { companyId: string | null; strategyId: string | null; userId: string | undefined; runId: number }
): boolean {
  return expected.companyId === current.companyId && expected.strategyId === current.strategyId && expected.userId === current.userId && expected.runId === current.runId;
}

export function hasIssueEditDiff(issue: IssueAnalysisRow, edits: IssueEdits[string] | undefined): boolean {
  return Object.entries(edits ?? {}).some(([field, value]) => value !== issue[field]);
}

export function issueEditMatchesLatest(base: IssueAnalysisRow | undefined, latest: IssueAnalysisRow): boolean {
  if (!base) return true;
  return String(base.title ?? '').normalize('NFKC').trim().toLocaleLowerCase() === String(latest.title ?? '').normalize('NFKC').trim().toLocaleLowerCase();
}

/** Latest AI rows replace untouched rows; edited rows keep their stable identity and field overrides. */
export function effectiveIssueRows(
  latestAiRows: IssueAnalysisRow[],
  edits: IssueEdits,
  editBases: IssueEditBases = {}
): IssueAnalysisRow[] {
  const latestIds = new Set(latestAiRows.map((issue) => issue.id));
  const matchingIds = new Set<string>();
  const latest = latestAiRows.map((issue) => {
    const base = editBases[issue.id];
    // The API may only reuse an ID for an equivalent issue. Require its original title
    // to remain identical before attaching edits; otherwise keep both versions separate.
    const canApply = issueEditMatchesLatest(base, issue);
    if (canApply) matchingIds.add(issue.id);
    return canApply ? applyIssueEdits(issue, edits[issue.id]) : issue;
  });
  const retainedEdited = Object.values(editBases)
    .filter((issue) => (!latestIds.has(issue.id) || !matchingIds.has(issue.id)) && hasIssueEditDiff(issue, edits[issue.id]))
    .map((issue) => applyIssueEdits(issue, edits[issue.id]));
  return [...latest, ...retainedEdited];
}

export function applyIssueEdits(issue: IssueAnalysisRow, edits: IssueEdits[string] | undefined): IssueAnalysisRow {
  return { ...issue, ...(edits ?? {}) };
}

/** Keep retained edits addressable when the model reuses an ID for a different issue. */
export function separateIssueIds(rows: IssueAnalysisRow[], bases: IssueEditBases = {}, edits: IssueEdits = {}): IssueAnalysisRow[] {
  const reserved = new Set(rows.map(row => row.id));
  const seen = new Set<string>();
  return rows.map(row => {
    const original = row.id;
    let id = original;
    let suffix = 0;
    while (seen.has(id) || !issueEditMatchesLatest(bases[id], row)) {
      id = original + '-split-' + (++suffix);
      // Reuse a previous split only if its original title still matches.
      while (reserved.has(id) || (edits[id] && !bases[id])) id = original + '-split-' + (++suffix);
    }
    seen.add(id);
    return id === original ? row : { ...row, id };
  });
}
