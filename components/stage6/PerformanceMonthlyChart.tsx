'use client';

import { useMemo } from 'react';
import { CartesianGrid, ComposedChart, LabelList, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { financeActualMonthsOf } from '@/lib/stage5/financeActualResults';
import { CHART_COLORS } from '@/lib/ui/tokens';
import type { PerformanceMetric } from '@/utils/stage6/performanceView';
import type { PlanActualProject } from '@/utils/stage6/planActualComparison';
import { parseFiscalYearEndMonth, fiscalYearOf } from '@/utils/stage6/investmentDemand';

const MILLION = 1_000_000;
const PLAN_COLOR = '#2875B8';
const monthsForYear = (year: number, endMonth: number) => Array.from({ length: 12 }, (_, i) => {
  const m = ((endMonth + i) % 12) + 1;
  const y = m > endMonth ? year - 1 : year;
  return `${y}-${String(m).padStart(2, '0')}`;
});

export function PerformanceMonthlyChart({ projects, fiscalYearEnd, fiscalYear, metric }: {
  projects: PlanActualProject[]; fiscalYearEnd: string | undefined; fiscalYear: number | null; metric: PerformanceMetric;
}) {
  const endMonth = parseFiscalYearEndMonth(fiscalYearEnd);
  const data = useMemo(() => {
    if (fiscalYear === null || endMonth === null) return [];
    const months = monthsForYear(fiscalYear, endMonth);
    const planned = new Map<string, number>();
    for (const project of projects) for (const item of project.items) {
      const plan = item.plan.find((p) => p.fiscalYear === fiscalYear);
      if (!plan || plan.months.length === 0) continue;
      const planValue = metric === 'REVENUE' ? item.kind === 'REVENUE_UP' ? plan.amountYen : 0
        : item.kind === 'REVENUE_UP' ? 0 : plan.amountYen * (item.operatingState === 'SUBTRACTS' ? -1 : 1);
      const each = planValue / plan.months.length;
      plan.months.forEach((month) => planned.set(month, (planned.get(month) ?? 0) + each));
    }
    const registered = new Map<string, number>();
    for (const project of projects) {
      for (const month of financeActualMonthsOf(project.items)) {
        if (fiscalYearOf(month.ym, endMonth) !== fiscalYear) continue;
        const value = metric === 'REVENUE' ? month.revenueYen : month.operatingIncomeYen;
        if (value !== null) registered.set(month.ym, (registered.get(month.ym) ?? 0) + value);
      }
    }
    let planCum = 0;
    let actualCum = 0;
    return months.map((month) => {
      planCum += planned.get(month) ?? 0;
      if (registered.has(month)) actualCum += registered.get(month)!;
      return { month: `${Number(month.slice(5))}月`, plan: planCum / MILLION, actual: registered.has(month) ? actualCum / MILLION : null };
    });
  }, [projects, fiscalYear, endMonth, metric]);
  const lastActualIndex = data.reduce((last, row, index) => (row.actual === null ? last : index), -1);
  const finalActualLabel = ({ x, y, value, index }: { x?: number | string; y?: number | string; value?: unknown; index?: number }) => {
    const px = Number(x);
    const py = Number(y);
    return index === lastActualIndex && typeof value === 'number' && Number.isFinite(px) && Number.isFinite(py)
      ? <text x={px} y={py - 12} textAnchor="middle" fontSize={13} fontWeight={700} fill={CHART_COLORS.actualTeal}>{value.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}</text>
      : null;
  };
  return <div className="space-y-2">
    <div className="h-72 w-full" role="img" aria-label="プロジェクトの月次累計推移">
      <ResponsiveContainer width="100%" height="100%"><ComposedChart data={data} margin={{ top: 16, right: 16, left: 4, bottom: 4 }}><CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid}/><XAxis dataKey="month" tick={{ fontSize: 13, fill: CHART_COLORS.axis }} tickLine={false}/><YAxis tick={{ fontSize: 13, fill: CHART_COLORS.axis }} width={56}/><Tooltip formatter={(v) => typeof v === 'number' ? `${v.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}百万円` : '未登録'}/><Legend iconSize={12} wrapperStyle={{ fontSize: 13 }}/><Line dataKey="plan" name="計画累計" stroke={PLAN_COLOR} strokeWidth={2.5} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false}/><Line dataKey="actual" name="実績累計" stroke={CHART_COLORS.actualTeal} strokeWidth={3} dot={{ r: 3.5 }} connectNulls={false} isAnimationActive={false}><LabelList dataKey="actual" content={finalActualLabel}/></Line></ComposedChart></ResponsiveContainer>
    </div>
    <span className="text-xs text-slate-500">単位：百万円。実績未登録月は線を描画していません。</span>
  </div>;
}
