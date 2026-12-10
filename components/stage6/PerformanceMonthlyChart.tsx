'use client';

import { useMemo } from 'react';
import { Area, CartesianGrid, ComposedChart, LabelList, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { financeActualMonthsOf } from '@/lib/stage5/financeActualResults';
import type { PerformanceMetric } from '@/utils/stage6/performanceView';
import type { PlanActualProject } from '@/utils/stage6/planActualComparison';
import { parseFiscalYearEndMonth, fiscalYearOf } from '@/utils/stage6/investmentDemand';
import { STAGE6_COLORS as C } from './stage6Palette';

const MILLION = 1_000_000;
const GRADIENT_ID = 'stage6-actual-fill';
const monthsForYear = (year: number, endMonth: number) => Array.from({ length: 12 }, (_, i) => {
  const m = ((endMonth + i) % 12) + 1;
  const y = m > endMonth ? year - 1 : year;
  return `${y}-${String(m).padStart(2, '0')}`;
});

export function PerformanceMonthlyChart({ projects, fiscalYearEnd, fiscalYear, metric, planKnown }: {
  projects: PlanActualProject[]; fiscalYearEnd: string | undefined; fiscalYear: number | null; metric: PerformanceMetric;
  /** 年度計画が算定済みか（既存の集計の未算定判定）。未算定なら計画線を描かない */
  planKnown: boolean;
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
    if (index !== lastActualIndex || typeof value !== 'number' || !Number.isFinite(px) || !Number.isFinite(py)) return null;
    return (
      <text x={px} y={py - 12} textAnchor="middle" fontSize={14} fontWeight={600} fill={C.actual}>
        {value.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}
      </text>
    );
  };
  return <div className="space-y-2">
    <div className="h-72 w-full" role="img" aria-label="プロジェクトの月次累計推移">
      <svg width="0" height="0" className="absolute" aria-hidden>
        <defs>
          <linearGradient id={GRADIENT_ID} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={C.actual} stopOpacity={0.14} />
            <stop offset="100%" stopColor={C.actual} stopOpacity={0} />
          </linearGradient>
        </defs>
      </svg>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 16, right: 24, left: 4, bottom: 4 }}>
          <CartesianGrid vertical={false} stroke={C.border} strokeOpacity={0.7} />
          <XAxis dataKey="month" tick={{ fontSize: 13, fill: C.muted }} tickLine={false} axisLine={false} />
          <YAxis tick={{ fontSize: 12, fill: C.muted }} width={56} tickLine={false} axisLine={false} />
          <Tooltip
            contentStyle={{ background: '#FFFFFF', border: `1px solid ${C.border}`, borderRadius: 12, boxShadow: '0 6px 20px rgba(0,0,0,0.06)', fontSize: 13, color: C.text }}
            formatter={(v) => (typeof v === 'number' ? `${v.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}百万円` : '未登録')}
          />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 13, color: C.text }} />
          <Area type="linear" dataKey="actual" name="実績累計" stroke="none" fill={`url(#${GRADIENT_ID})`} connectNulls={false} isAnimationActive={false} legendType="none" />
          {planKnown && (
            <Line type="linear" dataKey="plan" name="計画累計" stroke={C.muted} strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls={false} isAnimationActive={false} />
          )}
          <Line type="linear" dataKey="actual" name="実績累計" stroke={C.actual} strokeWidth={2.5} dot={{ r: 2.5, fill: C.actual, stroke: 'none' }} connectNulls={false} isAnimationActive={false}>
            <LabelList dataKey="actual" content={finalActualLabel} />
          </Line>
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <span className="text-xs" style={{ color: C.muted }}>単位：百万円。実績未登録月は線を描画していません。</span>
  </div>;
}
