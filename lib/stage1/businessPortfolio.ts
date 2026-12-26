import type { BusinessPortfolio, BusinessUnit, FinancePLRow, ValueAnalysis } from '@/types/strategy';
import { confirmedSegmentNames, financePLYearKey, type FinanceUnitConfirmed } from '@/utils/finance/financeInputUnits';

/** 事業ポートフォリオの固定の設定（STAGE1→2の引き渡しで自動生成する分の設定値） */
const GENERATED_META = {
  unitType: 'business',
  periodLabel: '期間未確認',
  currency: 'JPY',
  threshold: { growthBaseline: 0, profitBaseline: 0 },
} as const;

export type PortfolioInput = {
  segments: ReadonlyArray<{ id?: string; name?: string }>;
  financePL?: FinancePLRow[];
  financeUnitConfirmed?: FinanceUnitConfirmed;
  segmentValueAnalysis?: Record<string, ValueAnalysis>;
  segmentPL?: Record<string, FinancePLRow[]>;
  /** 既存の単位。分析の値がまだない事業は、既存の値を残す */
  fallback?: BusinessPortfolio | null;
};

/** 事業セグメントから事業ポートフォリオを生成する（単位の ID は事業名） */
export function buildBusinessPortfolio(input: PortfolioInput): BusinessPortfolio | null {
  const names = input.segments.map((s) => s?.name).filter((n): n is string => Boolean(n));
  if (names.length === 0) return null;

  const companyRows = input.financePL ?? [];
  const year = Math.max(0, ...companyRows.map((row) => financePLYearKey(row) ?? 0));
  const sameYear = (rows: FinancePLRow[] = []) => {
    const matches = rows.filter((row) => financePLYearKey(row) === year);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const companySales = input.financeUnitConfirmed?.pl?.includes(year) ? sameYear(companyRows)?.revenue : undefined;
  const confirmedSegments = confirmedSegmentNames(
    input.segments.flatMap(({ id, name }) => id && name ? [{ id, name }] : []),
    input.financeUnitConfirmed?.segmentPL ?? [],
  );
  const units: BusinessUnit[] = names.map((name) => {
    const va = input.segmentValueAnalysis?.[name] as
      | { revenueCagrPct?: unknown; operatingMarginPctLatest?: unknown }
      | undefined;
    const old = input.fallback?.units.find((u) => u.name === name);
    const actual = confirmedSegments.has(name) ? sameYear(input.segmentPL?.[name]) : undefined;
    const sales = actual?.revenue;
    const share = typeof companySales === 'number' && Number.isFinite(companySales) && companySales > 0 &&
      typeof sales === 'number' && Number.isFinite(sales) && sales >= 0 && sales <= companySales
      ? Number((100 * sales / companySales).toFixed(2))
      : undefined;
    return {
      id: name,
      name,
      growthRate: typeof va?.revenueCagrPct === 'number' ? va.revenueCagrPct : va ? 0 : (old?.growthRate ?? 0),
      profitMargin:
        typeof va?.operatingMarginPctLatest === 'number' ? va.operatingMarginPctLatest : va ? 0 : (old?.profitMargin ?? 0),
      revenueShare: share ?? 0,
      ...(share !== undefined ? {
        revenueShareYear: year,
        revenueYen: sales,
        ...(Number.isSafeInteger(actual?.operatingIncome) ? { operatingIncomeYen: actual?.operatingIncome } : {}),
      } : {}),
    };
  });

  return { ...GENERATED_META, periodLabel: units.some((unit) => unit.revenueShareYear) ? `FY${year}` : GENERATED_META.periodLabel, threshold: { ...GENERATED_META.threshold }, units };
}

/**
 * 事業ポートフォリオが、事業セグメントからの自動生成の形のままか。
 * 生成元と違う設定値、事業と一致しない単位がある場合は、独立して編集された可能性があるため false
 */
export function isGeneratedPortfolio(p: BusinessPortfolio | null | undefined, segmentNames: readonly string[]): boolean {
  if (!p) return true;
  if (p.unitType !== GENERATED_META.unitType || p.currency !== GENERATED_META.currency) return false;
  if (p.threshold?.growthBaseline !== 0 || p.threshold?.profitBaseline !== 0) return false;
  if (!Array.isArray(p.units) || !p.units.every((u) => u && u.id === u.name && segmentNames.includes(u.name))) return false;
  if (p.periodLabel === 'FY2025' || p.periodLabel === GENERATED_META.periodLabel) return true;
  return p.units.some((u) => Number.isInteger(u.revenueShareYear) && p.periodLabel === `FY${u.revenueShareYear}`);
}

/** 旧版の均等配分と固定ラベルを、実績として戦略生成に渡さない。 */
export function portfolioForStrategy(portfolio: unknown): unknown {
  if (!portfolio || typeof portfolio !== 'object' || !('units' in portfolio) || !Array.isArray(portfolio.units)) return portfolio;
  const stored = portfolio as BusinessPortfolio;
  const { units, periodLabel, ...metadata } = stored;
  if (!units.every((unit) => unit && typeof unit.name === 'string') ||
      !isGeneratedPortfolio(stored, units.map(({ name }) => name))) return portfolio;
  return {
    ...metadata,
    units: units.map(({ name, revenueShare, revenueShareYear, operatingIncomeYen, revenueYen }) => ({
      name,
      ...(Number.isInteger(revenueShareYear) && Number.isFinite(revenueShare) && periodLabel === `FY${revenueShareYear}`
        ? { revenueShare, fiscalYear: revenueShareYear, basis: '同年度の事業別売上高÷全社売上高',
            ...(Number.isSafeInteger(operatingIncomeYen) ? { operatingIncomeYen } : {}),
            ...(Number.isSafeInteger(revenueYen) ? { revenueYen } : {}) }
        : {}),
    })),
  };
}

export function resolvePortfolioForStrategy(state: {
  businessPortfolio?: BusinessPortfolio | null;
  businessSegments?: PortfolioInput['segments'];
  financePL?: FinancePLRow[];
  segmentPL?: PortfolioInput['segmentPL'];
  financeUnitConfirmed?: FinanceUnitConfirmed;
}): BusinessPortfolio | null | undefined {
  const segments = state.businessSegments ?? [];
  const stored = state.businessPortfolio;
  if (!isGeneratedPortfolio(stored, segments.flatMap(({ name }) => name ? [name] : []))) return stored;
  return buildBusinessPortfolio({ ...state, segments, fallback: stored }) ?? stored;
}
