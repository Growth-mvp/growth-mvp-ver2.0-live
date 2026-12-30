import { fillDetails } from '@/lib/autofill/management';
import { PL_KEYS, BS_KEYS, SEGMENT_BS_KEYS, hasFinanceValue } from '@/lib/autofill/filingCandidates';
import { normalizeCompanyName } from '@/lib/autofill/edinetIdentify';
import { summaryFollowsPL } from '@/lib/autofill/financeWrite';
import type { StrategyState } from '@/store/strategyStore';
import type { FinanceBSRow, FinancePLRow } from '@/types/strategy';
import { segmentNameKey } from './reportableSegments';
import type { Snapshot } from './schema';

type Stage1State = Pick<StrategyState,
  'companyName' | 'industry' | 'location' | 'employees' | 'ticker' | 'isListed' | 'fiscalYearEnd' |
  'businessContent' | 'businessSegments' | 'financePL' | 'financeBS' | 'financeSummary' | 'revision' |
  'setProfile' | 'setFinancePL' | 'setFinanceBS' | 'setFinanceSummary' |
  'segmentPL' | 'setSegmentPL' | 'segmentBS' | 'setSegmentBS'
>;

function mergeFinancialRows<T extends { year: number }>(current: T[], incoming: T[], keys: Array<Exclude<keyof T, 'year'>>): T[] | undefined {
  const rows = new Map(current.map((row) => [row.year, { ...row }]));
  if (rows.size !== current.length) return undefined;
  let changed = false;
  for (const next of incoming) {
    const row = rows.get(next.year) ?? ({ year: next.year } as T);
    for (const key of keys) {
      if (hasFinanceValue(row[key]) || !hasFinanceValue(next[key])) continue;
      row[key] = next[key];
      rows.set(row.year, row);
      changed = true;
    }
  }
  return changed ? [...rows.values()].sort((a, b) => a.year - b.year) : undefined;
}

export function applyStage1Inputs(state: Stage1State, snapshot: Snapshot): 'applied' | 'unchanged' | 'source_changed' {
  const sourceName = snapshot.publicData?.companyName;
  const inputs = snapshot.stage1Inputs;
  const business = snapshot.publicData?.business;
  if (!sourceName || (!inputs && !business)) return 'unchanged';

  if (normalizeCompanyName(state.companyName ?? '') !== normalizeCompanyName(sourceName) ||
      (state.ticker && inputs?.ticker && state.ticker.trim().toUpperCase() !== inputs.ticker) ||
      (state.revision !== undefined && snapshot.baseRevision !== undefined && state.revision !== snapshot.baseRevision)) {
    return 'source_changed';
  }

  const profile: Parameters<StrategyState['setProfile']>[0] = {};
  if (!state.businessContent?.trim() && business?.text?.trim()) profile.businessContent = business.text;
  if (!state.industry?.trim() && inputs?.industry?.trim()) profile.industry = inputs.industry;
  if (!state.location?.trim() && inputs?.location?.trim()) profile.location = inputs.location;
  if (!state.employees?.trim() && hasFinanceValue(inputs?.employees)) profile.employees = String(inputs.employees);
  if (!String(state.fiscalYearEnd ?? '').trim() && inputs?.fiscalYearEnd?.trim()) profile.fiscalYearEnd = inputs.fiscalYearEnd;
  if (!state.ticker?.trim() && inputs?.ticker?.trim()) profile.ticker = inputs.ticker;
  if (state.isListed == null && inputs?.isListed) profile.isListed = true;
  const segmentNames = new Set(inputs?.segmentNames?.filter((name) => name?.trim()));
  if (!state.businessSegments?.length && segmentNames.size) {
    profile.businessSegments = [...segmentNames].map((name) => {
      const disclosure = inputs?.segmentActuals?.find((segment) => segmentNameKey(segment.name) === segmentNameKey(name));
      const latest = [...(disclosure?.rows ?? [])].sort((a, b) => b.year - a.year)[0];
      return {
        id: crypto.randomUUID(), name,
        ...(disclosure?.summary?.trim() ? { summary: disclosure.summary } : {}),
        ...(hasFinanceValue(latest?.revenue) ? { revenue: latest.revenue / 1_000_000 } : {}),
        ...(hasFinanceValue(latest?.operatingIncome) ? { profit: latest.operatingIncome / 1_000_000 } : {}),
      };
    });
  }

  const previousPL = state.financePL ?? [];
  const pl = mergeFinancialRows<FinancePLRow>(previousPL, inputs?.pl ?? [], [...PL_KEYS]);
  const bs = mergeFinancialRows<FinanceBSRow>(state.financeBS ?? [], inputs?.bs ?? [], [...BS_KEYS]);
  const segments = profile.businessSegments ?? state.businessSegments ?? [];
  const enrichedSegments = segments.map((segment) => {
    const key=segmentNameKey(segment.name);
    const matches=inputs?.segmentActuals?.filter(candidate=>segmentNameKey(candidate.name)===key);
    return matches?.length===1 && segments.filter(s=>segmentNameKey(s.name)===key).length===1?fillDetails(segment,matches[0]):segment;
  });
  if (enrichedSegments.some((segment, index) => segment !== segments[index])) profile.businessSegments = enrichedSegments;
  const byName = new Map(Object.entries(state.segmentPL ?? {}));
  const segmentBS = new Map(Object.entries(state.segmentBS ?? {}));
  const changedSegments: string[] = [];
  const changedBS: string[] = [];
  for (const segment of segments) {
    const key = segmentNameKey(segment.name);
    if (segments.filter(({ name }) => segmentNameKey(name) === key).length !== 1) continue;
    const matches = inputs?.segmentActuals?.filter((candidate) => segmentNameKey(candidate.name) === key);
    if (matches?.length !== 1) continue;
    const merged = mergeFinancialRows(byName.get(segment.name) ?? [], matches[0].rows, [...PL_KEYS]);
    if (merged) {
      byName.set(segment.name, merged);
      changedSegments.push(segment.name);
    }
    const balance = mergeFinancialRows(segmentBS.get(segment.name) ?? [], matches[0].rows, [...SEGMENT_BS_KEYS]);
    if (balance) {
      segmentBS.set(segment.name, balance);
      changedBS.push(segment.name);
    }
  }
  if (Object.keys(profile).length) state.setProfile(profile);
  if (changedSegments.length) state.setSegmentPL(Object.fromEntries(byName), changedSegments);
  if (changedBS.length) state.setSegmentBS(Object.fromEntries(segmentBS), changedBS);
  if (pl) {
    state.setFinancePL(pl);
    const summary = summaryFollowsPL(state.financeSummary, previousPL, pl);
    // Legacy snapshots can hold an exact copy of the PL in financeSummary.
    // Match the existing company filing input path and leave independent summaries intact.
    if (summary) state.setFinanceSummary(summary as unknown as NonNullable<StrategyState['financeSummary']>);
  }
  if (bs) state.setFinanceBS(bs);
  return Object.keys(profile).length || pl || bs || changedSegments.length || changedBS.length ? 'applied' : 'unchanged';
}
