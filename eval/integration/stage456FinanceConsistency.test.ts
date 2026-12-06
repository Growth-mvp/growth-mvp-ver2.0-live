import type { Department, FinanceEffect, Project } from '@/types/strategy';
import { computeFinanceEffect } from '@/lib/financeEffect';
import { parseStage5FinanceActualIntent, requestStage5FinanceActual } from '@/lib/aiOperations/stage5FinanceActual';
import { buildProjectFinanceBlock } from '@/lib/ceoChat/projectFinance';
import { financeActualMonthsOf, financeActualTotalsOf } from '@/lib/stage5/financeActualResults';
import { financeActualKeyOf } from '@/lib/stage5/financeActuals';
import { applyFinanceActualBatch } from '@/lib/stage5/partialStrategyWrite';
import { buildFinanceEffectTrial, financeEffectPlanSource } from '@/utils/stage6/financeEffectPlan';
import { planActualProjectsOf } from '@/utils/stage6/planActualComparison';
import { projectPerformanceTableOf } from '@/utils/stage6/performanceView';

const M = 1_000_000;
const projectId = 'sales-project';
const ym = '2027-01';
const actorId = 'test-manager';
const nowIso = '2027-03-20T00:00:00Z';
const revenue: FinanceEffect = {
  kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 250 * M, amountBasis: 'ANNUAL',
  startYm: '2027-01', endYm: '2029-12', costRatePct: 50, sgaSameAsAddCost: true,
  source: 'USER_INPUT', sourceNote: '架空データ', confirmed: true,
};
const cost: FinanceEffect = {
  kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 5 * M, amountBasis: 'TOTAL',
  startYm: '2027-01', source: 'USER_INPUT', sourceNote: '架空データ', confirmed: true,
};
const departments = (extra?: Partial<Project>) => [{
  name: '開発部', projects: [{ id: projectId, title: '商業施設の改修提案と効果検証', financeEffect: revenue, financeEffects: [cost], ...extra }],
}] as Department[];

const years = (data: Department[], fiscalYearEnd = '3') =>
  buildFinanceEffectTrial({ departments: data, fiscalYearEnd, fiscalYears: [2027, 2028, 2029, 2030] }).years;

function record(data: Department[], ...changes: Parameters<typeof applyFinanceActualBatch>[1]['changes']): Department[] {
  const r = applyFinanceActualBatch(data, { projectId, actorId, nowIso, changes });
  if (!r.ok) throw new Error(r.reason);
  return r.departments as Department[];
}

describe('STAGE4・5・6 財務の整合性', () => {
  it('月割りと一回限りの費用を決算月ごとに計算する', () => {
    expect(computeFinanceEffect(revenue, { projectHasCostIncrease: true })).toMatchObject({
      annualRevenueYen: 250 * M, annualGrossProfitYen: 125 * M, annualOperatingEffectYen: 125 * M,
    });
    const trial = years(departments());
    expect(trial.map((y) => Math.round(y.revenueYen))).toEqual([62.5, 250, 250, 187.5].map((v) => v * M));
    expect(trial.map((y) => Math.round(y.revenueOperatingIncomeYen! + y.operatingEffectYen))).toEqual([26.25, 125, 125, 93.75].map((v) => v * M));
    expect(trial.map((y) => y.costIncreaseYen)).toEqual([5 * M, 0, 0, 0]);
    expect(years(departments(), '12').map((y) => Math.round(y.revenueYen))).toEqual([250, 250, 250, 0].map((v) => v * M));
  });

  it('売上原価・直接入力済み営業利益の費用を二重控除しない。追加販管費が不明なら営業利益は未算定', () => {
    expect(years(departments({ financeEffects: [{ ...cost, costIncludedInGrossProfit: true }] }))[0]).toMatchObject({
      revenueOperatingIncomeYen: 31.25 * M, costIncreaseYen: 0,
    });
    const direct = { ...revenue, operatingIncomeEffectYen: 120 * M, opIncomeIncludesAddCost: true };
    expect(years(departments({ financeEffect: direct }))[0]).toMatchObject({ revenueOperatingIncomeYen: 30 * M, costIncreaseYen: 0 });
    expect(years(departments({ financeEffect: { ...revenue, sgaSameAsAddCost: undefined }, financeEffects: [] }))[0].revenueOperatingIncomeYen).toBeNull();
  });

  it('月次登録を両ステージで照合し、同月更新・削除と履歴を保持する', () => {
    const empty = financeActualKeyOf(null);
    const data = record(departments(),
      { itemKey: 'EFFECT:REVENUE_UP', ym, amountYen: 25 * M, grossMarginPct: 50, expectedBeforeKey: empty },
      { itemKey: 'EFFECT:COST_INCREASE', ym, amountYen: 5 * M, expectedBeforeKey: empty },
      { itemKey: 'EFFECT:REVENUE_UP', ym: '2027-02', amountYen: 15 * M, grossMarginPct: 50, expectedBeforeKey: empty },
      { itemKey: 'EFFECT:REVENUE_UP', ym: '2027-03', amountYen: 20 * M, grossMarginPct: 50, expectedBeforeKey: empty },
      { itemKey: 'EFFECT:REVENUE_UP', ym: '2027-04', amountYen: 0, grossMarginPct: 50, expectedBeforeKey: empty },
    );
    const projects = planActualProjectsOf(data, '3');
    const months = financeActualMonthsOf(projects[0].items);
    expect(financeActualTotalsOf(months, 3, 2027)).toMatchObject({ revenueYen: 60 * M, operatingIncomeYen: 25 * M });
    expect(financeActualTotalsOf(months, 3, 2028)).toMatchObject({ revenueYen: 0, operatingIncomeYen: 0 });
    const plan = buildFinanceEffectTrial({ departments: data, fiscalYearEnd: '3', fiscalYears: [2027] });
    const comparison = projectPerformanceTableOf({ metric: 'REVENUE', currentFiscalYear: 2027, fiscalYearEnd: '3', trialProjects: plan.projects, projects, departments: data });
    expect(comparison.groups[0].rows[0]).toMatchObject({ targetYen: 62.5 * M, actualYen: 60 * M, achievement: { pct: 96, reference: false } });
    expect(financeEffectPlanSource(data)).toEqual(financeEffectPlanSource(departments()));
    expect(financeEffectPlanSource(departments({ financeEffect: { ...revenue, directAmountYen: 260 * M } }))).not.toEqual(financeEffectPlanSource(data));

    const before = data[0].projects[0].financeActuals![0];
    const revised = record(data, { itemKey: before.itemKey, ym, amountYen: 30 * M, expectedBeforeKey: financeActualKeyOf(before) });
    const updatedProject = revised[0].projects[0];
    const after = updatedProject.financeActuals!.find((a) => a.itemKey === before.itemKey && a.ym === ym)!;
    expect(after).toMatchObject({ amountYen: 30 * M, grossMarginPct: 50, recordedBy: actorId, updatedBy: actorId });
    expect(updatedProject.financeActualHistory).toEqual([{ changedBy: actorId, changedAt: nowIso, action: 'UPDATE', previous: before }]);
    const conflict = applyFinanceActualBatch(revised, { projectId, actorId, nowIso, changes: [{ itemKey: before.itemKey, ym, amountYen: 1, expectedBeforeKey: financeActualKeyOf(before) }] });
    expect(conflict).toEqual({ ok: false, reason: 'actual-conflict' });
    const deleted = record(revised, { itemKey: after.itemKey, ym, amountYen: null, expectedBeforeKey: financeActualKeyOf(after) });
    expect(deleted[0].projects[0].financeActuals!.filter((a) => a.itemKey === after.itemKey && a.ym === ym)).toHaveLength(0);
    expect(deleted[0].projects[0].financeActualHistory?.at(-1)?.action).toBe('DELETE');
  });

  it('未登録・0円・参考値を区別し、営業利益への関係が未確認の支出や設備投資を確定値から除く', () => {
    const data = record(departments(),
      { itemKey: 'EFFECT:REVENUE_UP', ym, amountYen: 25 * M, expectedBeforeKey: 'null' },
      { itemKey: 'EFFECT:COST_INCREASE', ym, amountYen: 5 * M, expectedBeforeKey: 'null' },
    );
    const comparison = planActualProjectsOf(data, '3');
    expect(financeActualMonthsOf(comparison[0].items)[0]).toMatchObject({
      revenueYen: 25 * M, operatingIncomeYen: null, referenceOperatingIncomeYen: 7.5 * M,
    });
    expect(financeActualTotalsOf(financeActualMonthsOf(comparison[0].items), 3, 2028)).toMatchObject({ revenueYen: null, operatingIncomeYen: null });
    const block = buildProjectFinanceBlock({ departments: data, fiscalYearEnd: '3', question: '2027年3月期の売上計画と営業利益実績', now: new Date(nowIso) });
    expect(block).toContain('62,500,000円（3か月分）');
    expect(block).toContain('参考営業利益 7,500,000円（計画粗利率）');
  });

  it('AIの日本語の登録・修正指示を、対象の項目と変更前の値を持つ承認案にする', () => {
    const text = 'このプロジェクトの2027年1月の売上実績を2,500万円、粗利率を50％、追加費用を500万円で登録して';
    const intent = parseStage5FinanceActualIntent(text);
    expect(intent).toMatchObject({ year: 2027, month: 1, amountYen: 25 * M, grossMarginPct: 50, additionalCostYen: 5 * M });
    expect(requestStage5FinanceActual({
      text, intent: intent!, companyId: 'test-company', strategyId: 'test-strategy', departments: departments(), selectedProjectId: projectId, contextTitle: null,
    })).toMatchObject({ kind: 'proposal', proposal: { grossMarginPct: 50, additionalCost: { amountYen: 5 * M, beforeKey: 'null' } } });
    const change = '1月の売上実績を3,000万円に修正して';
    const data = record(departments(), { itemKey: 'EFFECT:REVENUE_UP', ym, amountYen: 25 * M, grossMarginPct: 50, expectedBeforeKey: 'null' });
    expect(requestStage5FinanceActual({
      text: change, intent: parseStage5FinanceActualIntent(change)!, companyId: 'test-company', strategyId: 'test-strategy', departments: data, selectedProjectId: projectId, contextTitle: null,
    })).toMatchObject({ kind: 'proposal', proposal: { ym, amountYen: 30 * M, beforeAmountYen: 25 * M } });
  });
});
