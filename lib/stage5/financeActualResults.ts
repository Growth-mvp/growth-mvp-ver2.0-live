import type { FinanceActualEntry } from '@/types/strategy';
import { fiscalYearOf } from '@/utils/stage6/investmentDemand';
import type { PlanActualItem } from '@/utils/stage6/planActualComparison';

export type FinanceActualMonth = {
  ym: string;
  revenueYen: number | null;
  grossProfitYen: number | null;
  referenceGrossProfitYen: number | null;
  operatingIncomeYen: number | null;
  referenceOperatingIncomeYen: number | null;
  operatingIncomplete: boolean;
  missing: string[];
};

const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/;

function byMonth(items: readonly PlanActualItem[]): Map<string, Map<string, FinanceActualEntry>> {
  const months = new Map<string, Map<string, FinanceActualEntry>>();
  for (const item of items) {
    if (item.planState === 'AMBIGUOUS') continue;
    for (const actual of item.actuals) {
      if (!validMonth.test(actual.ym) || !Number.isSafeInteger(actual.amountYen) || actual.amountYen < 0) continue;
      const entries = months.get(actual.ym) ?? new Map();
      const existing = entries.get(item.itemKey);
      if (!existing || actual.recordedAt > existing.recordedAt) entries.set(item.itemKey, actual);
      months.set(actual.ym, entries);
    }
  }
  return months;
}

export function coversMonth(item: PlanActualItem, ym: string): boolean {
  if (item.kind === 'OPEX') return item.plan.some((p) => p.months.includes(ym));
  return !!item.startYm && ym >= item.startYm && (!item.endYm || ym <= item.endYm);
}

/** 月次の増分金額。実績粗利率を優先し、計画粗利率による試算は別の値として返す。 */
export function financeActualMonthsOf(
  items: readonly PlanActualItem[],
  minimumYm?: string | null,
): FinanceActualMonth[] {
  const revenue = items.find((i) => i.kind === 'REVENUE_UP' && i.planState !== 'AMBIGUOUS');
  const additional = items.find((i) => i.kind === 'COST_INCREASE' && i.planState !== 'AMBIGUOUS');
  return [...byMonth(items)].filter(([ym]) => !minimumYm || ym >= minimumYm).sort(([a], [b]) => a.localeCompare(b)).map(([ym, entries]) => {
    const sale = revenue ? entries.get(revenue.itemKey) : undefined;
    let otherOperatingYen: number | null = null;
    const missing = new Set<string>();
    if (!sale && revenue && coversMonth(revenue, ym)) missing.add('売上実績');

    for (const item of items) {
      if (item.kind === 'REVENUE_UP') continue;
      const entry = entries.get(item.itemKey);
      const sign = item.kind === 'COST_REDUCTION' ? 1
        : item.kind === 'COST_INCREASE' && item.operatingState === 'SUBTRACTS' ? -1
          : item.kind === 'OPEX' && item.operatingState === 'SUBTRACTS' ? -1 : null;
      if (item.kind === 'COST_INCREASE' && item.planState === 'NO_PLAN' && entry) missing.add('追加費用の計上方法');
      if (item.opexRelationUnknown && (entry || coversMonth(item, ym))) missing.add(`${item.label}の営業利益への計上方法`);
      if (sign === null) continue;
      if (entry) otherOperatingYen = (otherOperatingYen ?? 0) + sign * entry.amountYen;
      else if (coversMonth(item, ym)) missing.add(`${item.label}の実績`);
    }

    const actualRate = sale?.grossMarginPct;
    const referenceRate = revenue?.planGrossMarginPct;
    const rateValid = (rate: number | undefined): rate is number => typeof rate === 'number' && rate >= 0 && rate <= 100;
    const grossProfitYen = sale && rateValid(actualRate) ? Math.round(sale.amountYen * (actualRate / 100)) : null;
    const independentSga = sale?.additionalSgaYen ?? (additional && !revenue?.separateSgaRequired ? 0 : null);
    const referenceGross = sale && grossProfitYen === null && rateValid(referenceRate)
      ? Math.round(sale.amountYen * (referenceRate / 100)) : null;
    let operatingIncomeYen = otherOperatingYen;
    let referenceOperatingIncomeYen: number | null = null;
    if (sale) {
      if (independentSga === null) missing.add('追加販管費の実績（0円を含む）');
      if (grossProfitYen === null && referenceGross === null) missing.add('実績粗利率');
      if (missing.size > 0 || independentSga === null) {
        operatingIncomeYen = null;
      } else if (grossProfitYen === null) {
        referenceOperatingIncomeYen = referenceGross! - independentSga + (otherOperatingYen ?? 0);
        operatingIncomeYen = null;
      } else {
        operatingIncomeYen = grossProfitYen - independentSga + (otherOperatingYen ?? 0);
      }
    }
    return {
      ym, revenueYen: sale?.amountYen ?? null, grossProfitYen, referenceGrossProfitYen: referenceGross,
      operatingIncomeYen, referenceOperatingIncomeYen, operatingIncomplete: missing.size > 0, missing: [...missing],
    };
  });
}

export function financeActualTotalsOf(months: readonly FinanceActualMonth[], endMonth?: number, fiscalYear?: number) {
  const selected = endMonth === undefined || fiscalYear === undefined
    ? months : months.filter((m) => fiscalYearOf(m.ym, endMonth) === fiscalYear);
  const sum = (field: 'revenueYen' | 'operatingIncomeYen' | 'referenceOperatingIncomeYen') =>
    selected.reduce<number | null>((total, m) => m[field] === null ? total : (total ?? 0) + m[field], null);
  return {
    revenueYen: sum('revenueYen'),
    operatingIncomeYen: sum('operatingIncomeYen'),
    referenceOperatingIncomeYen: sum('referenceOperatingIncomeYen'),
    operatingIncomplete: selected.some((m) => m.operatingIncomplete || m.referenceOperatingIncomeYen !== null),
  };
}
