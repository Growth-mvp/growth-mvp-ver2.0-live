'use client';


import {
  CartesianGrid,
  Bar,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMil } from './financeSummaryModel';
import type { OutlookChartMetric, OutlookCharts } from './financeOutlookChartModel';
import { CHART_COLORS } from '@/lib/ui/tokens';

const millionText = (v: number | null) => (v === null ? '未算定' : formatMil(v * 1_000_000));
const signedMillionText = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatMil(Math.abs(v) * 1_000_000)}`;

function ChartCard({ metric }: { metric: OutlookChartMetric }) {
  const data = metric.points.map((p) => ({
    name: `${p.fiscalYear}年`,
    baseline: p.baselineMil,
    improvement: p.improvementMil,
    plan: p.planMil,
    reference: p.referenceMil,
    target: metric.targetInRange && p.fiscalYear === metric.targetFiscalYear ? metric.targetMil : null,
    actual: p.actualMil ?? null,
  }));
  const improvedYears = metric.points.filter((p) => p.kind === 'FORECAST' && (p.improvementMil ?? 0) !== 0);
  return (
    <div className="min-w-0 rounded-2xl bg-slate-50/70 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-medium text-slate-500">{metric.label}の見通し</h4>
        <span className="text-[11px] text-slate-500">単位：百万円</span>
      </div>
      <p className="mt-1 text-lg font-semibold tracking-tight text-slate-900">{metric.headline}</p>
      {metric.targetMil !== null && (
        <p className="mt-0.5 text-[11px] text-slate-500">
          経営目標 {formatMil(metric.targetMil * 1_000_000)} 百万円
          {metric.targetFiscalYear !== null ? `（${metric.targetFiscalYear}年度）` : ''}
        </p>
      )}
      <div className="mt-3 h-52" role="img" aria-label={`${metric.label}の経年グラフ`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 16, left: 4, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid} />
            <XAxis dataKey="name" tick={{ fontSize: 12, fill: CHART_COLORS.axis }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: CHART_COLORS.axis }} width={56} domain={['auto', 'auto']} />
            <Tooltip formatter={(v) => (typeof v === 'number' ? formatMil(v * 1_000_000) : '未算定')} />
            <Legend iconSize={10} wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="baseline" name="既存事業" fill="#CBD5E1" radius={[4, 4, 0, 0]} />
            <Bar dataKey="improvement" name="プロジェクト計画" fill="#64A8D6" stackId="outlook" radius={[4, 4, 0, 0]} />
            <Line
              type="linear"
              dataKey="baseline"
              name="既存事業の見通し"
              stroke={CHART_COLORS.baseline}
              strokeWidth={2}
              strokeDasharray="5 4"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
            <Line
              type="linear"
              dataKey="plan"
              name="施策効果を反映した見通し"
              stroke={CHART_COLORS.companyTarget}
              strokeWidth={2}
              connectNulls={false}
              isAnimationActive={false}
            />
            <Line type="linear" dataKey="actual" name="直近決算実績" stroke="#64748B" strokeWidth={2.5} connectNulls={false} dot={{ r: 3 }} isAnimationActive={false} />
            <Line
              type="linear"
              dataKey="target"
              name="経営目標"
              stroke={CHART_COLORS.targetPoint}
              strokeWidth={0}
              dot={{ r: 6, fill: CHART_COLORS.targetPoint, stroke: '#fff', strokeWidth: 1 }}
              activeDot={{ r: 7 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {improvedYears.length > 0 && (
        <details className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <summary className="cursor-pointer font-semibold text-slate-800">年度別の計算内訳</summary>
          <ul className="mt-2 space-y-0.5">
            {improvedYears.map((p) => (
              <li key={p.fiscalYear}>
                {p.fiscalYear}年：既存 {millionText(p.baselineMil)} ＋ 確認済みの改善 {signedMillionText(p.improvementMil ?? 0)} ＝ 算定済み分の参考値{' '}
                {millionText(p.referenceMil)}（百万円）
              </li>
            ))}
            <li className="text-slate-600">参考値は、未算定の項目（売上増加の営業利益など）を含みません。全体の確定見通しではありません。</li>
          </ul>
        </details>
      )}
      {metric.unknownYears.length > 0 && (
        <div className="mt-2 text-xs text-slate-700">
          <p className="text-xs text-slate-700">
            未算定：{metric.unknownYears.map((y) => `${y}年`).join('、')}（線を描いていません。0としては扱いません）
          </p>
          {metric.unknownReasons.map((r) => (
            <p key={r} className="mt-0.5 text-xs text-slate-600">
              理由：{r}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function FinanceOutlookCharts({ charts, active = 'revenue', onMetricChange = () => undefined }: { charts: OutlookCharts; active?: 'revenue' | 'operatingIncome'; onMetricChange?: (metric: 'revenue' | 'operatingIncome') => void }) {
  const metric = charts[active];
  const latest = metric.points.find((p) => p.kind === 'ACTUAL');
  const finalPoint = metric.points.at(-1);
  return (
    <section aria-label="売上高と営業利益の経年グラフ" className="space-y-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          ['直近決算実績', latest?.baselineMil ?? null],
          ['最終年度の経営目標', metric.targetMil],
          ['最終年度の業績見通し', finalPoint?.planMil ?? null],
        ].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 px-4 py-3"><div className="text-xs text-slate-500">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{typeof value === 'number' ? formatMil(value * 1_000_000) : '未算定'}<span className="ml-1 text-xs font-normal text-slate-500">百万円</span></div>{label === '最終年度の業績見通し' && metric.achievementPct !== null && <div className="text-xs text-slate-600">目標達成見込み {metric.achievementPct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%</div>}</div>)}
      </div>
      <div className="flex justify-end"><div role="tablist" aria-label="全社業績指標" className="inline-flex rounded-full bg-slate-100 p-0.5">{([['revenue','売上高'],['operatingIncome','営業利益']] as const).map(([key,label])=><button key={key} role="tab" aria-selected={active===key} onClick={()=>onMetricChange(key)} className={`rounded-full px-4 py-1 text-xs font-semibold ${active===key?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`}>{label}</button>)}</div></div>
      <p className="text-[11px] leading-5 text-slate-500">
        {charts.basisText}。確認済みの施策効果のみを加算（確定予測ではありません）
      </p>
      <ChartCard metric={metric} />
    </section>
  );
}
