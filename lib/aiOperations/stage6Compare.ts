import { buildFinanceOutlook, type FinanceOutlookInput } from '@/utils/stage6/financeOutlook';
import { readStoredFinancePlan } from '@/utils/stage6/financePlanSnapshot';
export type ScenarioComparison = { field: 'taxRate'; values: number[] };
/** Read-only sensitivity comparison; no stored plan or decision is changed. */
export function parseScenarioComparison(text: string): ScenarioComparison | null {
  const m = text.normalize('NFKC').trim().match(/^STAGE6の税率((?:\d+(?:\.\d+)?%と){1,2}\d+(?:\.\d+)?%)を比較して[。.]?$/);
  if (!m) return null;
  const values = m[1].split('と').map((v) => Number(v.slice(0, -1)) / 100);
  return values.every((v) => v >= 0 && v <= 1) && new Set(values).size === values.length ? { field: 'taxRate', values } : null;
}
export function compareStage6Scenarios(input: Omit<FinanceOutlookInput, 'domain'>, csv: unknown, companyId: string, comparison: ScenarioComparison): string {
  const raw = (csv as { financePlanAssumptions?: unknown } | null)?.financePlanAssumptions;
  const stored = readStoredFinancePlan(raw, companyId);
  if (stored.kind !== 'OK') return 'この会社の保存済み財務計画を確認できないため、シナリオ比較を実行できませんでした。';
  const money = (n: number | null | undefined) => typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n).toLocaleString('ja-JP')}円` : '未算定';
  const lines = ['税率以外は保存済み財務計画と現在のSTAGE1・4の条件を共通にした参考試算です。条件は保存していません。', '| 条件 | 年度 | 売上 | 営業利益 | 期末現預金 |', '|---|---|---|---|---|'];
  for (const value of comparison.values) {
    const domain = { ...stored.domain, assumptions: { ...stored.domain.assumptions, taxRate: value } };
    const result = buildFinanceOutlook({ ...input, domain });
    for (const year of result.financedPlan.years.filter((y) => y.kind === 'FORECAST')) {
      const pl = result.unifiedPl.years.find((y) => y.fiscalYear === year.year);
      lines.push(`| 税率${value * 100}% | ${year.year} | ${money(pl?.plan.revenueYen)} | ${money(pl?.plan.operatingIncomeYen)} | ${money(year.closingCashAfterFinancing.value)} |`);
    }
  }
  return lines.join('\n');
}
