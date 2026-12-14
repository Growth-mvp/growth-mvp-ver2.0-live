import type { Department } from '@/types/strategy';
import { buildFinanceEffectTrial } from '@/utils/stage6/financeEffectPlan';
import { planActualProjectsOf } from '@/utils/stage6/planActualComparison';
import { projectPerformanceTableOf } from '@/utils/stage6/performanceView';
import { buildStage6PlanBlock } from './stage6Plan';

const M = 1_000_000;
const CURRENT = 2027;

const DEPARTMENTS = [{ name: '営業部', projects: [{
  id: 'sales', title: '販路開拓',
  financeEffect: { kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', confirmed: true, sourceNote: '架空', amountBasis: 'TOTAL', directAmountYen: M, startYm: '2026-05', endYm: '2026-05' },
  financeActuals: [
    { itemKey: 'EFFECT:REVENUE_UP', ym: '2026-05', amountYen: 800_000 },
    { itemKey: 'EFFECT:REVENUE_UP', ym: '2026-06', amountYen: 400_000 },
  ],
}] }] as unknown as Department[];

describe('STAGE6の画面と相談APIの数値（同じ決算期・部門・施策・指標）', () => {
  const fiscalYearEnd = '3';
  const trial = buildFinanceEffectTrial({ departments: DEPARTMENTS, fiscalYearEnd, fiscalYears: [CURRENT] });
  const projects = planActualProjectsOf(DEPARTMENTS, fiscalYearEnd);

  it('画面の一覧は、計画100万・年度実績120万（うち期間外40万）・達成率80％', () => {
    const table = projectPerformanceTableOf({
      metric: 'REVENUE', currentFiscalYear: CURRENT, fiscalYearEnd, trialProjects: trial.projects, projects, departments: DEPARTMENTS,
    });
    const row = table.groups[0].rows[0];
    expect(row).toMatchObject({ targetYen: M, actualYen: 1_200_000, outsidePlanYen: 400_000, achievement: { pct: 80, reference: false } });
  });

  it('相談APIのブロックは、画面と同じ行の数値を渡す', () => {
    const block = buildStage6PlanBlock({
      csvFinanceData: null,
      companyId: 'company-verify',
      financePL: null,
      financeBS: null,
      departments: DEPARTMENTS,
      fiscalYearEnd,
      currentYear: 2026,
      companyTargets: null,
      simulationResults: null,
      question: '2027年3月期の販路開拓の売上高の達成率は？',
      now: new Date(2026, 11, 14),
    });
    expect(block).toContain('計画 1百万円｜年度実績 1.2百万円（うち計画期間外 400千円）｜達成率 80.0%');
  });
});
