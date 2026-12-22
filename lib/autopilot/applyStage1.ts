import { normalizeCompanyName } from '@/lib/autofill/edinetIdentify';
import { summaryFollowsPL } from '@/lib/autofill/financeWrite';
import type { StrategyState } from '@/store/strategyStore';
import type { FinanceBSRow, FinancePLRow } from '@/types/strategy';
import type { Snapshot } from './schema';

type Stage1State = Pick<StrategyState,
  'companyName' | 'industry' | 'location' | 'employees' | 'ticker' | 'isListed' | 'fiscalYearEnd' |
  'businessContent' | 'businessSegments' | 'financePL' | 'financeBS' | 'financeSummary' | 'revision' |
  'setProfile' | 'setFinancePL' | 'setFinanceBS' | 'setFinanceSummary'
>;

function mergeFinancialRows<T extends { year: number }>(current: T[], incoming: T[], keys: Array<Exclude<keyof T, 'year'>>): T[] | undefined {
  const rows = new Map(current.map((row) => [row.year, { ...row }]));
  if (rows.size !== current.length) return undefined;
  let changed = false;
  for (const next of incoming) {
    const row = rows.get(next.year) ?? ({ year: next.year } as T);
    for (const key of keys) {
      if (row[key] != null || next[key] == null) continue;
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
  if (!state.businessContent?.trim() && business?.text) profile.businessContent = business.text;
  if (!state.industry?.trim() && inputs?.industry) profile.industry = inputs.industry;
  if (!state.location?.trim() && inputs?.location) profile.location = inputs.location;
  if (!state.employees?.trim() && inputs?.employees !== undefined) profile.employees = String(inputs.employees);
  if (!String(state.fiscalYearEnd ?? '').trim() && inputs?.fiscalYearEnd) profile.fiscalYearEnd = inputs.fiscalYearEnd;
  if (!state.ticker?.trim() && inputs?.ticker) profile.ticker = inputs.ticker;
  if (state.isListed !== true && inputs?.isListed) profile.isListed = true;
  if (!state.businessSegments?.length && inputs?.segmentNames?.length) {
    profile.businessSegments = [...new Set(inputs.segmentNames)].map((name) => ({ id: crypto.randomUUID(), name }));
  }

  const previousPL = state.financePL ?? [];
  const pl = mergeFinancialRows<FinancePLRow>(previousPL, inputs?.pl ?? [], ['revenue', 'operatingIncome', 'netIncome']);
  const bs = mergeFinancialRows<FinanceBSRow>(state.financeBS ?? [], inputs?.bs ?? [], ['totalAssets', 'netAssets']);
  if (Object.keys(profile).length) state.setProfile(profile);
  if (pl) {
    state.setFinancePL(pl);
    const summary = summaryFollowsPL(state.financeSummary, previousPL, pl);
    // Legacy snapshots can hold an exact copy of the PL in financeSummary.
    // Match the existing company filing input path and leave independent summaries intact.
    if (summary) state.setFinanceSummary(summary as unknown as NonNullable<StrategyState['financeSummary']>);
  }
  if (bs) state.setFinanceBS(bs);
  return Object.keys(profile).length || pl || bs ? 'applied' : 'unchanged';
}
