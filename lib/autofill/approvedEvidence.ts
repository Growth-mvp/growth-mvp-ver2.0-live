import type { StrategyState } from '@/store/strategyStore';
import { PL_KEYS, BS_KEYS, type ApplicableCandidate, type Evidence } from './filingCandidates';

type FinanceState = Pick<StrategyState, 'financePL' | 'financeBS' | 'segmentPL' | 'segmentBS'>;

// Keep the document reading only when the approval really changed the cell to that amount.
// The evidence describes the import event, never a later hand edit.
export function approvedEvidence(candidate: ApplicableCandidate, before: FinanceState, after: FinanceState) {
  const saved: Record<string, Evidence> = {};
  const source = { ...candidate.evidence };
  for (const row of candidate.finance)
    for (const field of [...PL_KEYS, ...BS_KEYS]) {
      const cell = row[field];
      if (cell?.source.source !== 'EDINET') continue;
      const kind = PL_KEYS.some((k) => k === field) ? 'companyPL' : 'companyBS';
      source[JSON.stringify([kind, null, row.year, field])] = {
        raw: cell.value,
        unit: '円',
        ref: cell.source.docId,
        consolidation: cell.consolidation,
        fetchedAt: cell.source.fetchedAt,
      };
    }
  for (const [id, item] of Object.entries(source)) {
    const [kind, name, year, field] = JSON.parse(id);
    const factor = item.unit === '円' ? 1 : item.unit === '千円' ? 1000 : item.unit === '百万円' ? 1000000 : null;
    if ((item.requiresSourceReview && !(item.reviewable && item.reviewedByUser)) || !factor || !item.ref || (name && name in Object.prototype)) continue;
    const lookup = (state: FinanceState) => {
      const rows =
        kind === 'companyPL'
          ? state.financePL
          : kind === 'companyBS'
            ? state.financeBS
            : kind === 'segmentPL'
              ? state.segmentPL?.[name]
              : state.segmentBS?.[name];
      const row = rows?.find((r) => r.year === year);
      return (row as Record<string, unknown> | undefined)?.[field];
    };
    const value = lookup(after);
    if (value !== lookup(before) && value === Math.round(item.raw * factor)) saved[id] = item;
  }
  return saved;
}
