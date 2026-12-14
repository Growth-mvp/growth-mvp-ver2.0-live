'use client';

import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { stage6PlanDepartments } from '@/lib/cascade/projectLifecycle';
import type { Department, FinanceBSRow, FinancePLRow } from '@/types/strategy';
import { COMPANY_SWITCH_SAVE_MESSAGE, useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { supabase } from '@/utils/supabase/client';
import { buildInvestmentDemandSummary, fiscalYearOf, parseFiscalYearEndMonth } from '@/utils/stage6/investmentDemand';
import { buildFinanceEffectTrial, financeEffectPlanSource, opexHashInputFor } from '@/utils/stage6/financeEffectPlan';
import { buildCashFlowPlan } from '@/utils/stage6/cashflow';
import { buildDebtSchedule, type DebtSchedule } from '@/utils/stage6/debt';
import { invalidDrawMonthNameOf } from '@/utils/stage6/debtInputValidation';
import { buildFinanceOutlook, forecastHorizonOf } from '@/utils/stage6/financeOutlook';
import { withoutTargetPath } from '@/utils/stage6/financeEffectPlan';
import { UnifiedPlPanel } from './UnifiedPlPanel';
import { ConditionalCfPanel } from './ConditionalCfPanel';
import {
  FINANCE_PLAN_CALC_VERSION,
  applySavedFinancePlan,
  applyWorkingSnapshot,
  buildStoredFinancePlan,
  describeSaveError,
  financePlanUnsaved,
  freshnessLabel,
  hashOf,
  judgeFreshness,
  readStoredFinancePlan,
  sourceHashOf,
  toSavedFinancePlan,
  workingHashOf,
  type CalcSnapshotMeta,
  type FinancePlanDomain,
} from '@/utils/stage6/financePlanSnapshot';
import { CashFlowPanel, EMPTY_CASHFLOW_FORM, MILLION, type CashFlowForm } from './CashFlowSection';
import { DebtPanel, EMPTY_DEBT_FORM, fundingNeedOf, isDebtEntered, type DebtForm } from './DebtPanel';
import { FinanceVerdictPanel } from './FinanceVerdictPanel';
import { FinanceSummary } from './FinanceSummary';
import { FinanceOutlookCharts } from './FinanceOutlookCharts';
import { FinanceEffectProjectList } from './FinanceEffectProjectList';
import { useConsultFocus } from '@/hooks/useConsultFocus';
import { loanFieldOf } from '@/lib/aiOperations/stage6Input';
import { useStage6CommandStore } from '@/lib/aiOperations/stage6Command';
import { FINANCE_CONSULT_OWNER, buildFinanceConsultFocus } from './financeConsultFocus';
import Stage4ScenarioPanel from './Stage4ScenarioPanel';
import { PlanActualByProject } from './PlanActualByProject';
import { buildOutlookCharts } from './financeOutlookChartModel';
import { FundingDemandSection } from './FundingDemandSection';
import { BaseScenarioPanel } from './BaseScenarioPanel';
import { formatBarMillion } from './PerformanceBarChart';
import { CashBalanceChart } from './CashBalanceChart';
import { PerformanceMonthlyChart } from './PerformanceMonthlyChart';
import { planActualProjectsOf } from '@/utils/stage6/planActualComparison';
import {
  currentFiscalYearOf,
  fiscalPeriodLabel,
  type ProjectPerformanceRow,
  projectPerformanceTableOf,
  type PerformanceMetric,
} from '@/utils/stage6/performanceView';
import {
  FINANCE_TABS,
  SAVE_STATUS_LABEL,
  attentionSummary,
  buildUnconfirmedItems,
  deriveSaveStatus,
  provisionalFundingReasonsOf,
  repaymentOutlook,
  withProvisionalItem,
  type FinanceTab,
  type SaveStatus,
} from './financePlanStatus';
import { buildCashSummary, buildFundingStatus, buildTargetSummary, type FundingStatus } from './financeSummaryModel';
import {
  baseScenarioFormFrom,
  applyBaseScenarioInput,
  cashFlowFormFrom,
  debtFormFrom,
  toBaseScenario,
  toCashFlowAssumptions,
  toDebtDomain,
  type BaseScenarioForm,
  toDebtInput,
} from './financePlanForm';

const EMPTY_DEPARTMENTS: Department[] = [];
const EMPTY_PL: FinancePLRow[] = [];
const EMPTY_BS: FinanceBSRow[] = [];
const NOW_YEAR = new Date().getFullYear();

const SAVE_STATUS_CLASS: Record<SaveStatus, string> = {
  SAVING: 'bg-accent-soft text-accent-ink',
  FAILED: 'bg-danger-soft text-danger',
  UNSAVED: 'bg-caution-soft text-caution',
  STALE: 'bg-caution-soft text-caution',
  SAVED: 'bg-success-soft text-success',
  NOT_SAVED: 'bg-slate-200 text-slate-700',
};

function TabHeader({ tab }: { tab: FinanceTab }) {
  const entry = FINANCE_TABS.find((t) => t.key === tab);
  return (
    <div>
      <h3 className="text-base font-bold text-slate-900">{entry?.label}</h3>
      <p className="mt-1 text-sm leading-relaxed text-slate-600 break-keep">{entry?.description}</p>
    </div>
  );
}

export function FinancePlanSection() {
  const companyId = useStrategyStore((s: StrategyState) => s.companyId ?? null);
  return <FinancePlanContent key={companyId ?? 'no-company'} companyId={companyId} />;
}

function PerformanceColumns() {
  return <colgroup><col /><col className="w-[22%]" /><col className="w-[22%]" /><col className="w-[18%]" /></colgroup>;
}

function PerformanceRow({
  name, row, total,
}: {
  name: string;
  row: Pick<ProjectPerformanceRow, 'targetYen' | 'targetLabel' | 'actualYen' | 'actualLabel' | 'actualNote' | 'outsidePlanYen' | 'achievement'>;
  total?: boolean;
}) {
  return (
    <tr className="border-t border-slate-100 align-top text-slate-900">
      <th scope="row" className={`py-3 pr-3 text-left leading-snug ${total ? 'font-semibold' : 'font-normal'}`}>{name}</th>
      <td className="py-3 px-2 text-right tabular-nums">
        {row.targetYen === null
          ? <span className="text-xs text-slate-500">{row.targetLabel ?? '未算定'}</span>
          : <span className="text-base font-semibold">{formatBarMillion(row.targetYen)}</span>}
      </td>
      <td className="py-3 px-2 text-right tabular-nums">
        {row.actualYen === null
          ? <span className="text-xs text-slate-500">{row.actualLabel ?? '未登録'}</span>
          : <span className="text-base font-semibold">{formatBarMillion(row.actualYen)}</span>}
        {row.outsidePlanYen != null && <div className="text-[11px] text-slate-500">うち期間外 {formatBarMillion(row.outsidePlanYen)}</div>}
        {row.actualNote && <div className="text-[11px] text-bluegray-deep">{row.actualNote}</div>}
      </td>
      <td className="py-3 pl-2 text-right tabular-nums">
        {row.achievement.pct === null
          ? <span className="text-[11px] leading-snug text-slate-500">{row.achievement.text}</span>
          : <span className="text-base font-semibold">
              {row.achievement.pct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%
              {row.achievement.reference && <span className="ml-1 text-[10px] text-slate-500">参考</span>}
            </span>}
      </td>
    </tr>
  );
}

function FinancePlanContent({ companyId }: { companyId: string | null }) {
  const storedDepartments = useStrategyStore((s: StrategyState) =>
    Array.isArray(s.departments) ? s.departments : EMPTY_DEPARTMENTS,
  );
  const departments = useMemo(() => stage6PlanDepartments(storedDepartments) as typeof storedDepartments, [storedDepartments]);
  const strategyId = useStrategyStore((s: StrategyState) => s.strategyId ?? null);
  const fiscalYearEnd = useStrategyStore((s: StrategyState) => s.fiscalYearEnd);
  const companyTargets = useStrategyStore((s: StrategyState) => s.companyTargets);
  const financePL = useStrategyStore((s: StrategyState) => (Array.isArray(s.financePL) ? s.financePL : EMPTY_PL));
  const financeBS = useStrategyStore((s: StrategyState) => (Array.isArray(s.financeBS) ? s.financeBS : EMPTY_BS));
  const storedRaw = useStrategyStore(
    (s: StrategyState) => (s.csvFinanceData as Record<string, unknown> | undefined)?.financePlanAssumptions,
  );
  const csvFinanceData = useStrategyStore((s: StrategyState) => s.csvFinanceData);
  const savedHash = useStrategyStore((s: StrategyState) => s.financePlanSavedHash);
  const saveStrategyData = useStrategyStore((s: StrategyState) => s.saveStrategyData);
  const storeDirty = useStrategyStore((s: StrategyState) => s.dirty);
  const stage6Command = useStage6CommandStore((s) => s.pending);
  const clearStage6Command = useStage6CommandStore((s) => s.clearPending);

  const stored = useMemo(() => readStoredFinancePlan(storedRaw, companyId), [storedRaw, companyId]);

  const [tab, setTab] = useState<FinanceTab>('target');
  const [cfForm, setCfForm] = useState<CashFlowForm>(() =>
    stored.kind === 'OK' ? cashFlowFormFrom(stored.domain.assumptions) : EMPTY_CASHFLOW_FORM,
  );
  const [scenarioForm, setScenarioForm] = useState<BaseScenarioForm>(() =>
    stored.kind === 'OK' ? baseScenarioFormFrom(stored.domain.assumptions.baseScenario) : {},
  );
  const [debtForm, setDebtForm] = useState<DebtForm>(() =>
    stored.kind === 'OK' ? debtFormFrom(stored.domain) : EMPTY_DEBT_FORM,
  );
  const [editVersion, setEditVersion] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  /** 保存に成功した財務条件の版（内容のハッシュ）。入力が変わったら解除する（保存済みと確実に言えるときだけ値を持つ） */
  const [savedPlanHash, setSavedPlanHash] = useState<string | null>(null);
  /** 「詳しく確認する」が開いているか（相談文脈に、画面に出ている内容だけを含めるため） */
  const [detailOpen, setDetailOpen] = useState(false);
  const [projectDetailsOpen, setProjectDetailsOpen] = useState(false);
  const setCfFormByUser: Dispatch<SetStateAction<CashFlowForm>> = (action) => {
    setCfForm(action);
    setEditVersion((v) => v + 1);
    setSaveFailed(false);
    setSavedPlanHash(null);
  };
  const setScenarioFormByUser: Dispatch<SetStateAction<BaseScenarioForm>> = (action) => {
    setScenarioForm(action);
    setEditVersion((v) => v + 1);
    setSaveFailed(false);
    setSavedPlanHash(null);
  };
  const setDebtFormByUser: Dispatch<SetStateAction<DebtForm>> = (action) => {
    setDebtForm(action);
    setEditVersion((v) => v + 1);
    setSaveFailed(false);
    setSavedPlanHash(null);
  };
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [computedAt] = useState(() => new Date().toISOString());

  const investment = useMemo(
    () => buildInvestmentDemandSummary(departments, fiscalYearEnd),
    [departments, fiscalYearEnd],
  );
  const opexNotInPlanYearly = useMemo(() => opexHashInputFor(departments, fiscalYearEnd), [departments, fiscalYearEnd]);
  const fiscalYearEndMonth = parseFiscalYearEndMonth(fiscalYearEnd);
  const fiscalYearEndSet = fiscalYearEndMonth !== null;
  const assumptions = useMemo(
    () => ({ ...toCashFlowAssumptions(cfForm), baseScenario: toBaseScenario(scenarioForm) }),
    [cfForm, scenarioForm],
  );
  const horizonYears = useMemo(
    () => forecastHorizonOf(financePL, NOW_YEAR, companyTargets),
    [financePL, companyTargets],
  );

  const investmentInput = useMemo(
    () => ({
      yearlyByCategory: investment.yearlyByCategory,
      unclassifiedYen: investment.unclassifiedYen,
      unscheduledYen: investment.unscheduledYen,
      candidateYen: investment.candidateYen,
      basisPendingYen: investment.basisPendingYen,
    }),
    [investment],
  );

  // 1段目：借入なしの計算（予測年度と基準年度の確定に使う）
  const basePlan = useMemo(
    () =>
      buildCashFlowPlan(
        { financePL, financeBS, investment: investmentInput, assumptions, fiscalYearEndSet, horizonYears },
        NOW_YEAR,
      ),
    [financePL, financeBS, investmentInput, assumptions, fiscalYearEndSet, horizonYears],
  );
  const forecastYears = useMemo(
    () => basePlan.years.filter((y) => y.kind === 'FORECAST').map((y) => y.year),
    [basePlan],
  );
  const stage1Debt = useMemo(() => {
    if (basePlan.bsBaseYear === null) return null;
    const row = financeBS.find((r) => r.year === basePlan.bsBaseYear) as FinanceBSRow | undefined;
    const v = row?.interestBearingDebt;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }, [financeBS, basePlan.bsBaseYear]);

  const debtEntered = isDebtEntered(debtForm);

  const schedule: DebtSchedule = useMemo(
    () => buildDebtSchedule(toDebtInput(debtForm, forecastYears, stage1Debt, fiscalYearEndMonth)),
    [debtForm, forecastYears, stage1Debt, fiscalYearEndMonth],
  );

  // 参考：目標への補間の経路（業績予測ではない。資金判定には使わない）
  const referencePlan = useMemo(
    () =>
      buildCashFlowPlan(
        {
          financePL,
          financeBS,
          investment: investmentInput,
          assumptions,
          fiscalYearEndSet,
          debt: debtEntered ? schedule : undefined,
          horizonYears,
        },
        NOW_YEAR,
      ),
    [financePL, financeBS, investmentInput, assumptions, fiscalYearEndSet, debtEntered, schedule, horizonYears],
  );

  const currentDomain: FinancePlanDomain = useMemo(() => {
    const d = toDebtDomain(debtForm, forecastYears);
    return { assumptions, existingLoans: d.existingLoans, newLoans: d.newLoans, dividendsYen: d.dividendsYen };
  }, [debtForm, forecastYears, assumptions]);

  useEffect(() => {
    if (!stage6Command) return;
    if (stage6Command.companyId !== companyId || stage6Command.strategyId !== strategyId) {
      clearStage6Command();
      return;
    }
    const scenarioField = stage6Command.field === 'scenarioRevenueYen' || stage6Command.field === 'scenarioOperatingIncomeYen';
    const scenarioValue = scenarioField && stage6Command.year !== undefined
      ? currentDomain.assumptions.baseScenario?.[stage6Command.year]?.[stage6Command.field === 'scenarioRevenueYen' ? 'revenueYen' : 'operatingIncomeYen'] ?? null
      : null;
    const loan = loanFieldOf(stage6Command.field);
    const loans = loan?.bucket === 'new' ? currentDomain.newLoans : currentDomain.existingLoans;
    const loanTarget = loan ? loans.find((l) => l.id === loan.id) : undefined;
    const currentValue = loan ? (loanTarget as unknown as Record<string, unknown> | undefined)?.[loan.key] ?? null : scenarioField
      ? scenarioValue
      : currentDomain.assumptions[stage6Command.field as keyof typeof currentDomain.assumptions];
    if (currentValue !== stage6Command.beforeValue) {
      setSaveMessage('画面の試算条件が入力案を作った後に変わったため、反映しませんでした。条件を確認してもう一度指示してください。');
      clearStage6Command();
      return;
    }
    if (loan) {
      if (!loanTarget) { setSaveMessage('対象の借入が見つかりません。反映しませんでした。'); clearStage6Command(); return; }
      const keys: Record<string, string> = { annualRate: 'rate', amountYen: 'amount', balanceYen: 'balance', termYears: 'term', graceYears: 'grace', drawYear: 'drawYear', drawMonth: 'drawMonth' };
      const value = String(loan.key === 'annualRate' ? stage6Command.value * 100 : ['amountYen', 'balanceYen'].includes(loan.key) ? stage6Command.value / MILLION : stage6Command.value);
      setDebtFormByUser((previous) => loan.bucket === 'new'
        ? { ...previous, newLoans: previous.newLoans.map((row) => row.id === loan.id ? { ...row, [keys[loan.key]]: value } : row) }
        : { ...previous, existing: previous.existing.map((row) => row.id === loan.id ? { ...row, [keys[loan.key]]: value } : row) });
      setTab('debt');
      setSaveMessage('承認した借入条件を入力欄に反映しました。返済試算を確認し、「財務計画を保存」を押してください。');
      clearStage6Command();
      return;
    }
    if (scenarioField) {
      if (stage6Command.year === undefined) {
        setSaveMessage('シナリオの対象年度を確認できないため、反映しませんでした。');
        clearStage6Command();
        return;
      }
      const year = stage6Command.year;
      const metric = stage6Command.field === 'scenarioRevenueYen' ? 'revenue' : 'operatingIncome';
      setScenarioFormByUser((previous) => applyBaseScenarioInput(previous, year, metric, stage6Command.value));
      setTab('target');
      setSaveMessage('承認した年度別シナリオを入力欄に反映しました。試算結果を確認し、保存する場合は「財務計画を保存」を押してください。');
      clearStage6Command();
      return;
    }
    const fieldKeys = {
      targetRevenueYen: 'targetRevenue', targetOperatingIncomeYen: 'targetOperatingIncome', targetYear: 'targetYear',
      minCashYen: 'minCash', taxRate: 'taxRate', depreciationYen: 'depreciation',
      arRatio: 'ar', inventoryRatio: 'inventory', apRatio: 'ap',
    } as const;
    const key = fieldKeys[stage6Command.field as keyof typeof fieldKeys];
    const percentField = ['taxRate', 'arRatio', 'inventoryRatio', 'apRatio'].includes(stage6Command.field);
    const value = key === 'targetYear' ? String(stage6Command.value)
      : percentField ? String(stage6Command.value * 100)
        : String(stage6Command.value / MILLION);
    setCfFormByUser((previous) => ({ ...previous, [key]: value }));
    setTab('target');
    setSaveMessage('承認した条件を入力欄に反映しました。試算結果を確認し、保存する場合は「財務計画を保存」を押してください。');
    clearStage6Command();
  }, [stage6Command, clearStage6Command, companyId, strategyId, currentDomain]);

  const financeOutlook = useMemo(
    () =>
      buildFinanceOutlook({
        financePL,
        financeBS,
        departments,
        fiscalYearEnd,
        companyTargets,
        domain: currentDomain,
        currentYear: NOW_YEAR,
      }),
    [financePL, financeBS, departments, fiscalYearEnd, companyTargets, currentDomain],
  );
  const { target: unifiedTarget, effectTrial, unifiedPl, conditionalCf, baselinePlan } = financeOutlook;

  // 資金判定：既存事業の増減＋確認済み施策効果（統一PL）を前提にし、目標補間は使わない（銀行向け計画書と同じ計算）
  const fundingPlan = financeOutlook.financedPlan;

  const [perfMetric, setPerfMetric] = useState<PerformanceMetric>('REVENUE');
  const planActualProjects = useMemo(() => planActualProjectsOf(departments, fiscalYearEnd), [departments, fiscalYearEnd]);
  const [selectedFiscalYear, setSelectedFiscalYear] = useState<number | null>(null);
  const endMonth = parseFiscalYearEndMonth(fiscalYearEnd);
  const currentFiscalYear = currentFiscalYearOf(new Date(), endMonth);
  const fiscalYears = useMemo(() => {
    if (endMonth === null || currentFiscalYear === null) return [];
    const years = new Set([currentFiscalYear, ...effectTrial.years.map((year) => year.fiscalYear)]);
    for (const project of planActualProjects) {
      for (const item of project.items) {
        item.plan.forEach((p) => years.add(p.fiscalYear));
        item.actuals.forEach((a) => years.add(fiscalYearOf(a.ym, endMonth)));
      }
    }
    return [...years].sort((a, b) => a - b);
  }, [endMonth, currentFiscalYear, planActualProjects, effectTrial.years]);
  const perfYear = selectedFiscalYear !== null && fiscalYears.includes(selectedFiscalYear) ? selectedFiscalYear : currentFiscalYear;
  useConsultFocus('stage6-performance', perfYear === null ? null : {
    stage: 6, stage6Performance: { fiscalYear: perfYear, metric: perfMetric },
  });
  const performanceTrial = useMemo(() => buildFinanceEffectTrial({
    departments, fiscalYearEnd, fiscalYears: perfYear === null ? [] : [perfYear], monthlyFiscalYear: perfYear ?? undefined,
  }), [departments, fiscalYearEnd, perfYear]);
  const perfTable = useMemo(() => projectPerformanceTableOf({
    metric: perfMetric,
    currentFiscalYear: perfYear,
    fiscalYearEnd,
    trialProjects: performanceTrial.projects,
    projects: planActualProjects,
    departments,
  }), [perfMetric, perfYear, fiscalYearEnd, performanceTrial.projects, planActualProjects, departments]);
  const total = perfTable.total;
  const currentMeta: CalcSnapshotMeta = useMemo(
    () => ({
      calcVersion: FINANCE_PLAN_CALC_VERSION,
      companyId,
      baseYear: basePlan.baseYear,
      bsBaseYear: basePlan.bsBaseYear,
      assumptionsHash: hashOf(toSavedFinancePlan(currentDomain)),
      sourceHash: sourceHashOf({
        financePL,
        financeBS,
        investment: {
          approvedReadyYen: investment.approvedReadyYen,
          unapprovedReadyYen: investment.unapprovedReadyYen,
          unclassifiedYen: investment.unclassifiedYen,
          unscheduledYen: investment.unscheduledYen,
          candidateYen: investment.candidateYen,
          basisPendingYen: investment.basisPendingYen,
          yearlyByCategory: investment.yearlyByCategory,
          opexNotInPlanYearly,
        },
        fiscalYearEnd: fiscalYearEnd || undefined,
        projectPlanInputs: financeEffectPlanSource(departments),
      }),
      unconfirmed: {
        unapprovedReadyYen: investment.unapprovedReadyYen,
        unclassifiedYen: investment.unclassifiedYen,
        unscheduledYen: investment.unscheduledYen,
        candidateYen: investment.candidateYen,
        basisPendingYen: investment.basisPendingYen,
      },
      computedAt,
    }),
    [companyId, basePlan.baseYear, basePlan.bsBaseYear, currentDomain, financePL, financeBS, investment, opexNotInPlanYearly, fiscalYearEnd, departments, computedAt],
  );

  useEffect(() => {
    if (editVersion === 0 || !companyId || !strategyId) return;
    const savedAt = new Date().toISOString();
    const plan = {
      companyId, strategyId,
      snapshot: buildStoredFinancePlan({ domain: currentDomain, companyId, meta: currentMeta, savedAt }),
    };
    const state = useStage6CommandStore.getState();
    state.setWorkingPlan(plan);
    return () => state.clearWorkingPlan(plan);
  }, [editVersion, companyId, strategyId, currentDomain, currentMeta]);

  const hasInput =
    Object.values(cfForm).some((v) => v.trim() !== '') ||
    Object.values(scenarioForm).some((e) => e.revenue.trim() !== '' || e.operatingIncome.trim() !== '') ||
    isDebtEntered(debtForm);
  const savedMeta = stored.kind === 'OK' ? stored.meta : null;
  const freshness = judgeFreshness(savedMeta, currentMeta);
  const unsaved = financePlanUnsaved({
    currentHash: currentMeta.assumptionsHash,
    savedHash,
    workingHash: workingHashOf(csvFinanceData),
    hasInput,
  });
  const saveStatus = deriveSaveStatus({ saving, failed: saveFailed, unsaved, freshness });

  const provisionalReasons = provisionalFundingReasonsOf({
    revenueChanged: unifiedPl.years.some((y) => y.effect.revenueUpYen !== 0),
    assumptions,
  });
  const fundingNeed = fundingNeedOf(fundingPlan.years.filter((y) => y.kind === 'FORECAST')).need;
  const outlook = repaymentOutlook({
    debtEntered,
    years: fundingPlan.years.filter((y) => y.kind === 'FORECAST'),
  });
  const unconfirmed = withProvisionalItem(
    buildUnconfirmedItems({
      investment,
      existingLoanCount: debtForm.existing.length,
      debtEntered,
      minCashEntered: cfForm.minCash.trim() !== '',
      plan: fundingPlan,
      schedule,
    }),
    provisionalReasons,
  );
  const requiredCount = unconfirmed.filter((i) => i.required).length;
  const tabCount = (key: FinanceTab) => unconfirmed.filter((i) => i.tab === key).length;

  const save = async () => {
    if (!companyId) {
      setSaveMessage('会社が特定できないため保存しません。');
      return;
    }
    const latest = useStrategyStore.getState();
    if (latest.companyId !== companyId || latest.strategyId !== strategyId || latest.pendingCompanyId) {
      setSaveMessage('会社の切り替え中のため保存しませんでした。画面を再読み込みしてください。');
      return;
    }
    const invalidMonthName = invalidDrawMonthNameOf(debtForm.newLoans);
    if (invalidMonthName) {
      setSaveFailed(true);
      setSavedPlanHash(null);
      setSaveMessage(`「${invalidMonthName}」の実行月が不正です。1〜12の整数を入力してから保存してください。`);
      return;
    }
    let changedBy: string;
    try {
      const { data: authData, error: authError } = await supabase.auth.getUser();
      if (authError || !authData.user?.id) throw new Error('auth_missing');
      changedBy = authData.user.id;
    } catch {
      setSaveFailed(true);
      setSavedPlanHash(null);
      setSaveMessage('認証ユーザーを確認できないため、財務計画を保存しませんでした。再ログインしてください。');
      return;
    }
    setSaving(true);
    setSaveMessage(null);
    setSaveFailed(false);
    const savedAt = new Date().toISOString();
    const meta: CalcSnapshotMeta = { ...currentMeta, computedAt: savedAt };
    const snapshot = buildStoredFinancePlan({ domain: currentDomain, companyId, meta, savedAt, updatedBy: changedBy });
    try {
      const res = (await saveStrategyData({
        reason: 'manual', force: true, conflictRetry: false,
        expectedScope: { companyId, strategyId, revision: latest.revision },
        patch: { csvFinanceData: applySavedFinancePlan(latest.csvFinanceData, snapshot, changedBy) as StrategyState['csvFinanceData'] },
      })) as {
        ok?: boolean;
        skipped?: boolean;
        reason?: string;
        code?: string;
      };
      if (res?.ok || (res?.skipped && res.reason === 'same_hash')) {
        setSavedPlanHash(currentMeta.assumptionsHash);
        return;
      }
      if (res?.skipped && res.reason === 'company_switching') {
        setSaveFailed(true);
        setSaveMessage(COMPANY_SWITCH_SAVE_MESSAGE);
      } else if (res?.skipped) {
        setSaveFailed(true);
        setSaveMessage(`保存されませんでした（${res.reason ?? '理由不明'}）。もう一度お試しください。`);
      } else {
        setSaveFailed(true);
        setSaveMessage(describeSaveError({ code: res?.code, message: res?.reason }));
      }
    } catch (e) {
      setSaveFailed(true);
      setSaveMessage(describeSaveError({ message: e instanceof Error ? e.message : undefined }));
    } finally {
      setSaving(false);
    }
  };

  const saveNeedsAction = saveStatus === 'FAILED' || saveStatus === 'STALE' || saveStatus === 'UNSAVED';
  const saveDetail =
    saveStatus === 'FAILED' ? '入力内容は画面に残っています。もう一度保存してください。' : saveStatus === 'STALE' || saveStatus === 'UNSAVED' ? '' : freshnessLabel(freshness);

  const targetSummary = buildTargetSummary({ unifiedPl, target: unifiedTarget });
  const outlookCharts = buildOutlookCharts(financeOutlook, targetSummary);
  const cashSummary = buildCashSummary(conditionalCf);
  const fundingStatus: FundingStatus =
    provisionalReasons.length > 0
      ? { kind: 'JUDGED', label: '暫定（確定判定なし）', detail: '売上増加に伴う運転資金・税率の前提が未確認です', tone: 'hold' }
      : buildFundingStatus({ outlook });
  const firstRequired = unconfirmed.find((i) => i.required);
  const requiredItem = requiredCount > 0 && firstRequired ? { count: requiredCount, tab: firstRequired.tab } : null;
  const hasStatusNote =
    saveNeedsAction || !!saveMessage || stored.kind === 'DIFFERENT_COMPANY' || stored.kind === 'INVALID';

  // 相談文脈：保存済みと確実に言えるときだけ saved=true にする（再読込直後は保存の記録がないため false）
  const formSaved = savedPlanHash !== null && savedPlanHash === currentMeta.assumptionsHash && !saving;
  const planSaved = formSaved && !storeDirty;
  useConsultFocus(
    FINANCE_CONSULT_OWNER,
    buildFinanceConsultFocus({
      detailTab: detailOpen ? tab : null,
      formSaved,
      planSaved,
      sourceSaved: !storeDirty,
      charts: outlookCharts,
      cash: cashSummary,
      funding: fundingStatus,
      forecastYears,
      scenario: scenarioForm,
      effect: { included: effectTrial.included.length, excluded: effectTrial.excluded.length },
      investment,
      attention: attentionSummary(investment.items),
      cfForm,
      debtForm,
      reconciliation: schedule.reconciliation,
      verdict: {
        provisional: provisionalReasons.length > 0,
        debtEntered,
        years: fundingPlan.years.filter((y) => y.kind === 'FORECAST'),
        fundingNeed,
      },
    }),
  );

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="finance-outlook-title"
        className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 id="finance-outlook-title" className="text-[18px] font-medium text-zinc-900">
            経営計画の実現見通し
          </h2>
          <button
            type="button"
            onClick={save}
            disabled={saving || !companyId}
            className="shrink-0 rounded-xl bg-accent-action px-3 py-1.5 text-[13px] font-medium text-white hover:bg-accent-hover disabled:bg-zinc-300"
          >
            {saving ? '保存中…' : '財務計画を保存'}
          </button>
        </div>

        {hasStatusNote && (
          <div className="min-w-0 text-xs text-slate-700">
            {saveNeedsAction && (
              <p>
                <span className={`rounded-full px-2 py-0.5 font-semibold ${SAVE_STATUS_CLASS[saveStatus]}`}>
                  {SAVE_STATUS_LABEL[saveStatus]}
                </span>
                {saveDetail && <span className="ml-2 text-slate-600">{saveDetail}</span>}
              </p>
            )}
            {saveMessage && (
              <p className={`mt-1 ${saveFailed ? 'text-danger' : 'text-slate-800'}`}>{saveMessage}</p>
            )}
            {stored.kind === 'DIFFERENT_COMPANY' && (
              <p className="mt-1 text-caution">別の会社の保存データは表示しません。</p>
            )}
            {stored.kind === 'INVALID' && (
              <p className="mt-1 text-danger">保存された前提を読み込めませんでした：{stored.error}</p>
            )}
          </div>
        )}

        <div className="space-y-6">
          <h3 className="text-base font-semibold tracking-tight text-slate-900">① 会社は目標に向かって成長しているか</h3>
          <FinanceOutlookCharts charts={outlookCharts} active={perfMetric === 'REVENUE' ? 'revenue' : 'operatingIncome'} onMetricChange={(metric) => setPerfMetric(metric === 'revenue' ? 'REVENUE' : 'OPERATING_INCOME')} contribution={total} fiscalYear={perfYear} />
          <h3 className="pt-3 text-base font-semibold tracking-tight text-slate-900">② プロジェクトは成果を上げているか</h3>
          <div className="flex justify-end"><label className="text-xs text-slate-600">年度<select value={perfYear ?? ''} aria-label="プロジェクト年度" onChange={(e) => setSelectedFiscalYear(Number(e.target.value))} className="ml-2 rounded-lg border border-slate-200 bg-white px-2 py-1">{fiscalYears.map((year) => <option key={year} value={year}>{fiscalPeriodLabel(year, endMonth)}</option>)}</select></label></div>
          <PerformanceMonthlyChart projects={planActualProjects} monthlyPlan={performanceTrial.monthlyPlan ?? []} metric={perfMetric} planKnown={total.targetYen !== null} />
          <div className="space-y-4">
            {perfTable.groups.map((group) => (
              <details key={group.deptIndex} className="min-w-0 overflow-x-auto rounded-xl bg-slate-50 px-3">
                <summary className="cursor-pointer py-3 text-sm font-semibold text-slate-900">{group.deptName}<span className="ml-3 text-xs font-normal text-slate-500">計画 {group.subtotal.targetYen === null ? group.subtotal.targetLabel : formatBarMillion(group.subtotal.targetYen)}　実績 {group.subtotal.actualYen === null ? group.subtotal.actualLabel : formatBarMillion(group.subtotal.actualYen)}　達成率 {group.subtotal.achievement.pct === null ? '—' : `${group.subtotal.achievement.pct.toFixed(1)}%${group.subtotal.achievement.reference ? "（参考）" : ""}`}</span></summary>
                <table className="mt-2 w-full table-fixed text-sm">
                  <PerformanceColumns />
                  <thead>
                    <tr className="text-[11px] text-slate-500">
                      <th className="py-1 pr-2 text-left font-medium">プロジェクト</th>
                      <th className="py-1 px-2 text-right font-medium whitespace-nowrap">年度計画</th>
                      <th className="py-1 px-2 text-right font-medium whitespace-nowrap">年度実績</th>
                      <th className="py-1 pl-2 text-right font-medium whitespace-nowrap">計画期間内の達成率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => (
                      <PerformanceRow key={row.projectIndex} name={row.projectTitle} row={row} />
                    ))}
                    {group.rows.length > 1 && <PerformanceRow name="部門小計" row={group.subtotal} total />}
                  </tbody>
                </table>
              </details>
            ))}
            <table aria-label="全社のプロジェクト増分合計" className="w-full table-fixed border-t-2 border-slate-900 text-sm">
              <PerformanceColumns />
              <tbody><PerformanceRow name="全社合計（増分）" row={total} total /></tbody>
            </table>
          </div>
          <details className="rounded-lg bg-slate-50 px-3 py-2" onToggle={(event) => setProjectDetailsOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-xs font-semibold text-slate-800">プロジェクト別の財務効果・登録状況・月次実績</summary>
            <div className="mt-3 space-y-3">
              <FinanceEffectProjectList projects={effectTrial.projects} years={effectTrial.years} />
              <PlanActualByProject departments={departments} fiscalYearEnd={fiscalYearEnd} selectedFiscalYear={perfYear} financePlans={performanceTrial.projects} consultVisible={projectDetailsOpen} />
            </div>
          </details>
        </div>

        <div className="space-y-3">
          <h3 className="text-base font-semibold tracking-tight text-slate-900">③ 資金は足りるか</h3>
          <CashBalanceChart
            cf={conditionalCf}
            minCashYen={assumptions.minCashYen}
            fundingLabel={fundingStatus.label}
            fundingDetail={fundingStatus.detail}
          />
          <details className="rounded-lg bg-slate-50 px-3 py-2">
            <summary className="cursor-pointer text-xs font-semibold text-slate-800">営業CF・資金判定の詳細</summary>
            <div className="mt-3">
              <FinanceSummary
                cash={cashSummary}
                funding={fundingStatus}
                requiredItem={requiredItem}
                onNavigate={setTab}
              />
            </div>
          </details>
          <p className="text-xs text-slate-600">投資・運転資金・借入返済・キャッシュフローの詳細は「財務計画の詳細・設定」にあります。</p>
        </div>
      </section>

      <details
        className="rounded-2xl border border-zinc-200 bg-white p-5"
        onToggle={(e) => setDetailOpen(e.currentTarget.open)}
      >
        <summary className="cursor-pointer text-[18px] font-medium text-zinc-900">財務計画の詳細・設定</summary>
        <p className="mt-2 text-[13px] text-zinc-600">
          既存事業の増減、投資、借入・返済、配当、最低現預金の入力は、ここで行います。開くと入力欄が表示されます。
        </p>
        <div className="mt-4 space-y-4">
        <div role="tablist" aria-label="財務計画の作業タブ" className="grid grid-cols-2 gap-2 md:grid-cols-5">
        {FINANCE_TABS.map((t) => {
          const active = tab === t.key;
          const count = t.key === 'target' || t.key === 'verdict' ? 0 : tabCount(t.key);
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              className={`flex min-h-[3.25rem] min-w-0 items-center justify-center rounded-lg border px-1.5 py-2 text-center text-xs leading-snug break-keep 2xl:text-sm ${
                active
                  ? 'border-accent-action bg-accent-action font-semibold text-white'
                  : 'border-zinc-300 bg-zinc-100 font-medium text-zinc-700 hover:bg-zinc-200'
              }`}
            >
              <span className="min-w-0">
                {t.label}
                {count > 0 && (
                  <span className="ml-1 inline-block rounded-full bg-caution-soft px-1.5 text-xs text-caution">{count}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div role="tabpanel" className="min-w-0 border-t border-slate-200 pt-5">
        {tab === 'target' && (
          <div className="space-y-6">
            <TabHeader tab="target" />
            <BaseScenarioPanel
              years={forecastYears}
              baseYear={basePlan.baseYear}
              baseRevenueYen={baselinePlan.years.find((y) => y.kind === 'ACTUAL')?.revenue.value ?? null}
              baseOperatingIncomeYen={baselinePlan.years.find((y) => y.kind === 'ACTUAL')?.operatingIncome.value ?? null}
              planned={Object.fromEntries(
                baselinePlan.years
                  .filter((y) => y.kind === 'FORECAST')
                  .map((y) => [y.year, { revenueYen: y.revenue.value, operatingIncomeYen: y.operatingIncome.value }]),
              )}
              mode={baselinePlan.basisMode}
              form={scenarioForm}
              setForm={setScenarioFormByUser}
            />
            <UnifiedPlPanel plan={unifiedPl} trial={effectTrial} />
            <p className="text-xs leading-relaxed text-slate-600 break-keep">
              目標に至る補間の経路は「3. お金は足りるか」の参考情報にあります。
            </p>
            {companyId && strategyId && (
              <details className="rounded-xl border border-slate-200 p-4">
                <summary className="cursor-pointer text-sm font-semibold text-slate-700">
                  STAGE4の参考シナリオ（正式な財務効果とは別の参考）
                </summary>
                <div className="mt-3">
                  <Stage4ScenarioPanel companyId={companyId} strategyId={strategyId} departments={departments} />
                </div>
              </details>
            )}
          </div>
        )}

        {tab === 'investment' && (
          <div className="space-y-6">
            <TabHeader tab="investment" />
            <FundingDemandSection />
          </div>
        )}

        {tab === 'cashflow' && (
          <div className="space-y-4">
            <TabHeader tab="cashflow" />
            <ConditionalCfPanel cf={conditionalCf} />
            <section
              aria-label="目標補間の経路と前提入力（参考情報）"
              className="space-y-4 rounded-lg border border-dashed border-slate-300 bg-slate-50/40 p-4"
            >
              <div>
                <h4 className="text-sm font-bold text-slate-700">目標補間の経路と前提入力（参考情報）</h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 break-keep">
                  この表は経営目標へ到達する仮想的な経路で、業績予測ではありません。条件付きCFが未算定でも、この表の値で代用しません。税率・減価償却費・比率・目標の前提入力もここにあります。
                </p>
              </div>
              <CashFlowPanel plan={referencePlan} form={cfForm} setForm={setCfFormByUser} />
            </section>
          </div>
        )}

        {tab === 'debt' && (
          <div className="space-y-4">
            <TabHeader tab="debt" />
            <DebtPanel form={debtForm} setForm={setDebtFormByUser} forecastYears={forecastYears} schedule={schedule} plan={fundingPlan} />
          </div>
        )}

        {tab === 'verdict' && (
          <div className="space-y-4">
            <TabHeader tab="verdict" />
            <ul className="list-disc space-y-0.5 pl-5 text-xs leading-relaxed text-slate-600 break-keep">
              <li>目的：借入・返済を含む資金の不足と返済余力を、参考として判定する。</li>
              <li>前提：STAGE1の財務実績、既存事業の年度別増減、確認済みの施策効果（統一PL）。運転資金は比率から推計し、経営目標では補完しない。</li>
              <li>結果：売上増加があり運転資金・税率が未入力なら暫定（確定判定しない）。必要な前提が欠ける年度は評価保留とし、判定しない。</li>
            </ul>
            <p className="rounded-lg bg-bluegray-mist p-3 text-xs leading-relaxed text-bluegray-deep break-keep">
              この判定は、既存事業の計画と確認済みの施策効果に基づく参考判定です。未確認の施策効果は含まず、目標への補間は使いません。確定予測ではありません。
            </p>
            <FinanceVerdictPanel
              plan={fundingPlan}
              schedule={schedule}
              debtEntered={debtEntered}
              fundingNeed={fundingNeed}
              items={unconfirmed}
              provisionalReasons={provisionalReasons}
              onNavigate={setTab}
            />
          </div>
        )}
      </div>
        </div>
      </details>
    </div>
  );
}
