import { compareStage6Scenarios, parseScenarioComparison } from './stage6Compare';
import { buildStoredFinancePlan, type CalcSnapshotMeta } from '@/utils/stage6/financePlanSnapshot';
it('2〜3案の比較指示だけ読み、相談・範囲外・同じ条件は実行しない', () => {
  expect(parseScenarioComparison('STAGE6の税率20%と30%と40%を比較して')?.values).toEqual([0.2, 0.3, 0.4]);
  for (const s of ['税率を比較したい', 'STAGE6の税率20%と20%を比較して', 'STAGE6の税率20%と101%を比較して']) expect(parseScenarioComparison(s)).toBeNull();
});
it('共通計算で複数案を比較し、保存済み条件を変更しない', () => {
  const domain = { assumptions: { minCashYen: 0, taxRate: 0.3, depreciationYen: 0, arRatio: 0, inventoryRatio: 0, apRatio: 0, targetRevenueYen: null, targetOperatingIncomeYen: null, targetYear: null }, existingLoans: [], newLoans: [], dividendsYen: {} };
  const csv = { financePlanAssumptions: buildStoredFinancePlan({ domain, companyId: 'c1', savedAt: '2026-12-05', meta: {} as CalcSnapshotMeta }) };
  const before = JSON.stringify(csv);
  const text = compareStage6Scenarios({ financePL: [{ year: 2025, revenue: 10000000, operatingIncome: 1000000 }], financeBS: [{ year: 2025, cash: 1000000 }], departments: [], fiscalYearEnd: '3', companyTargets: [], currentYear: 2026 }, csv, 'c1', { field: 'taxRate', values: [0.2, 0.3] });
  expect(text).toContain('税率20%'); expect(text).toContain('税率30%'); expect(text).toContain('条件は保存していません');
  expect(JSON.stringify(csv)).toBe(before);
  expect(compareStage6Scenarios({ financePL: [], financeBS: [], departments: [], companyTargets: [], fiscalYearEnd: '3', currentYear: 2026 }, csv, 'other', { field: 'taxRate', values: [0.2, 0.3] })).toContain('確認できない');
});
