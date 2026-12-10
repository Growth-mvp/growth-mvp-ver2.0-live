'use client';

import { useMemo } from 'react';
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { financeActualMonthsOf } from '@/lib/stage5/financeActualResults';
import type { PerformanceMetric } from '@/utils/stage6/performanceView';
import type { PlanActualProject } from '@/utils/stage6/planActualComparison';
import { parseFiscalYearEndMonth, fiscalYearOf } from '@/utils/stage6/investmentDemand';

const MILLION = 1_000_000;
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
    return months.map((month, index) => {
      planCum += planned.get(month) ?? 0;
      if (registered.has(month)) actualCum += registered.get(month)!;
      return { month: `${Number(month.slice(5))}月`, plan: planCum / MILLION, actual: registered.has(month) ? actualCum / MILLION : null };
    });
  }, [projects, fiscalYear, endMonth, metric]);
  const planFinal = data.at(-1)?.plan ?? 0;
  const actualFinal = [...data].reverse().find((row) => row.actual !== null)?.actual ?? null;
  const pct = planFinal !== 0 && actualFinal !== null ? actualFinal / planFinal * 100 : null;
  return <div className="space-y-3">
    <div className="grid grid-cols-3 gap-3 text-center">{[['年度計画', planFinal], ['実績累計', actualFinal], ['年度計画達成率', pct]].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 px-3 py-2"><div className="text-xs text-slate-500">{label}</div><div className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{typeof value === 'number' ? `${value.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}${label === '年度計画達成率' ? '%' : ''}` : '未登録'}</div></div>)}</div>
    <div className="h-64 w-full" role="img" aria-label="プロジェクトの月次累計推移">
      <ResponsiveContainer width="100%" height="100%"><ComposedChart data={data} margin={{ top: 12, right: 16, left: 4, bottom: 4 }}><CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0"/><XAxis dataKey="month" tick={{ fontSize: 11 }}/><YAxis tick={{ fontSize: 11 }} width={54}/><Tooltip formatter={(v) => typeof v === 'number' ? `${v.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}百万円` : '未登録'}/><Line dataKey="plan" name="計画累計" stroke="#2875B8" strokeDasharray="6 4" dot={false} connectNulls={false}/><Line dataKey="actual" name="実績累計" stroke="#159C89" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false}/></ComposedChart></ResponsiveContainer>
    </div>
    <span className="text-[11px] text-slate-500">単位：百万円。実績未登録月は線を描画していません。</span>
  </div>;
}
