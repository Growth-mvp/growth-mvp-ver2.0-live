'use client';


import {
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMil } from './financeSummaryModel';
import { formatBarMillion } from './PerformanceBarChart';
import type { OutlookChartMetric, OutlookCharts } from './financeOutlookChartModel';
import type { ProjectPerformanceRow } from '@/utils/stage6/performanceView';
import { CHART_COLORS } from '@/lib/ui/tokens';

const ACTUAL_COLOR = CHART_COLORS.actualTeal;
const PLAN_COLOR = '#2875B8';
const TARGET_COLOR = '#1E4E8C';
const BASELINE_COLOR = '#CBD5E1';
const IMPROVEMENT_COLOR = '#8FB8DE';

const millionText = (v: number | null) => (v === null ? '未算定' : formatMil(v * 1_000_000));
const signedMillionText = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatMil(Math.abs(v) * 1_000_000)}`;

export type ContributionRow = Pick<ProjectPerformanceRow, 'targetYen' | 'targetLabel' | 'actualYen' | 'actualLabel' | 'actualNote' | 'achievement'>;

function ContributionStrip({ fiscalYear, contribution }: { fiscalYear: number | null; contribution: ContributionRow }) {
  const { targetYen, targetLabel, actualYen, actualLabel, actualNote, achievement } = contribution;
  const diff = targetYen !== null && actualYen !== null ? actualYen - targetYen : null;
  const cells = [
    { label: '年度計画', value: targetYen === null ? null : formatBarMillion(targetYen), fallback: targetLabel ?? '未算定', note: null },
    { label: '登録実績累計', value: actualYen === null ? null : formatBarMillion(actualYen), fallback: actualLabel ?? '未登録', note: actualNote },
    {
      label: '計画との差',
      value: diff === null ? null : `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${formatBarMillion(Math.abs(diff))}`,
      fallback: targetYen === null ? (targetLabel ?? '未算定') : (actualLabel ?? '未登録'),
      note: null,
    },
    {
      label: '達成率',
      value: achievement.pct === null ? null : `${achievement.pct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%`,
      fallback: achievement.text ?? '—',
      note: achievement.reference ? '参考' : null,
    },
  ];
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-slate-600">プロジェクト貢献額{fiscalYear !== null ? `（${fiscalYear}年度）` : ''}・単位：百万円</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cells.map((cell) => (
          <div key={cell.label} className="rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
            <div className="text-xs text-slate-500">{cell.label}</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-900">
              {cell.value ?? <span className="text-xs font-medium text-slate-500">{cell.fallback}</span>}
            </div>
            {cell.note && <div className="text-[11px] text-slate-600">{cell.note}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function ChartCard({ metric, contribution, fiscalYear }: { metric: OutlookChartMetric; contribution?: ContributionRow; fiscalYear: number | null }) {
  const data = metric.points.map((p) => ({
    name: `${p.fiscalYear}年`,
    baseline: p.kind === 'FORECAST' ? p.baselineMil : null,
    improvement: p.improvementMil,
    plan: p.planMil,
    actual: p.actualMil ?? null,
  }));
  const finalIndex = data.length - 1;
  const finalPlanLabel = ({ x, y, value, index }: { x?: number | string; y?: number | string; value?: unknown; index?: number }) => {
    const px = Number(x);
    const py = Number(y);
    return index === finalIndex && typeof value === 'number' && Number.isFinite(px) && Number.isFinite(py)
      ? <text x={px} y={py - 12} textAnchor="middle" fontSize={14} fontWeight={700} fill={PLAN_COLOR}>{formatMil(value * 1_000_000)}</text>
      : null;
  };
  const improvedYears = metric.points.filter((p) => p.kind === 'FORECAST' && (p.improvementMil ?? 0) !== 0);
  return (
    <div className="min-w-0 rounded-2xl bg-slate-50/70 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-base font-semibold text-slate-700">{metric.label}の見通し</h4>
        <span className="text-xs text-slate-500">単位：百万円</span>
      </div>
      <p className="mt-1 text-xl font-semibold tracking-tight text-slate-900">{metric.headline}</p>
      {metric.targetMil !== null && (
        <p className="mt-0.5 text-xs text-slate-600">
          最終年度目標の水準 {formatMil(metric.targetMil * 1_000_000)} 百万円
          {metric.targetFiscalYear !== null ? `（${metric.targetFiscalYear}年度）` : ''}。途中年度の正式な経営目標ではありません
        </p>
      )}
      <div className="mt-3 h-72" role="img" aria-label={`${metric.label}の経年グラフ`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 24, right: 24, left: 4, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid} />
            <XAxis dataKey="name" tick={{ fontSize: 14, fill: CHART_COLORS.axis }} tickLine={false} />
            <YAxis tick={{ fontSize: 13, fill: CHART_COLORS.axis }} width={60} domain={['auto', 'auto']} />
            <Tooltip formatter={(v) => (typeof v === 'number' ? formatMil(v * 1_000_000) : '未算定')} />
            <Legend iconSize={12} wrapperStyle={{ fontSize: 13 }} />
            {metric.targetInRange && metric.targetMil !== null && (
              <ReferenceLine
                y={metric.targetMil}
                stroke={TARGET_COLOR}
                strokeDasharray="8 5"
                strokeWidth={2}
                ifOverflow="extendDomain"
                label={{
                  value: `最終年度目標 ${formatMil(metric.targetMil * 1_000_000)}百万円（${metric.targetFiscalYear}年度の水準）`,
                  position: 'insideTopRight',
                  fill: TARGET_COLOR,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              />
            )}
            <Bar dataKey="baseline" name="既存事業" fill={BASELINE_COLOR} radius={[4, 4, 0, 0]} />
            <Bar dataKey="improvement" name="プロジェクト計画" fill={IMPROVEMENT_COLOR} stackId="outlook" radius={[4, 4, 0, 0]} legendType={metric.breakdown ? 'rect' : 'none'} />
            <Bar dataKey="actual" name="直近決算実績" fill={ACTUAL_COLOR} radius={[4, 4, 0, 0]}>
              <LabelList
                dataKey="actual"
                position="top"
                formatter={(v: unknown) => (typeof v === 'number' ? formatMil(v * 1_000_000) : '')}
                fontSize={14}
                fontWeight={700}
                fill={ACTUAL_COLOR}
              />
            </Bar>
            <Line type="linear" dataKey="plan" name="業績見通し（施策効果を反映）" stroke={PLAN_COLOR} strokeWidth={3} dot={{ r: 4 }} connectNulls={false} isAnimationActive={false}>
              <LabelList dataKey="plan" content={finalPlanLabel} />
            </Line>
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {contribution && <div className="mt-3"><ContributionStrip fiscalYear={fiscalYear} contribution={contribution} /></div>}
      {improvedYears.length > 0 && (
        <details className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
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

export function FinanceOutlookCharts({
  charts, active = 'revenue', onMetricChange = () => undefined, contribution, fiscalYear = null,
}: {
  charts: OutlookCharts;
  active?: 'revenue' | 'operatingIncome';
  onMetricChange?: (metric: 'revenue' | 'operatingIncome') => void;
  contribution?: ContributionRow;
  fiscalYear?: number | null;
}) {
  const metric = charts[active];
  const latest = metric.points.find((p) => p.kind === 'ACTUAL');
  const finalPoint = metric.points.at(-1);
  return (
    <section aria-label="売上高と営業利益の経年グラフ" className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          ['直近決算実績', latest?.baselineMil ?? null],
          ['最終年度の経営目標', metric.targetMil],
          ['最終年度の業績見通し', finalPoint?.planMil ?? null],
        ].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 px-4 py-3"><div className="text-sm text-slate-600">{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{typeof value === 'number' ? formatMil(value * 1_000_000) : '未算定'}<span className="ml-1 text-xs font-normal text-slate-500">百万円</span></div>{label === '最終年度の業績見通し' && metric.achievementPct !== null && <div className="text-xs text-slate-600">目標達成見込み {metric.achievementPct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%</div>}</div>)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs leading-5 text-slate-600">{charts.basisText}。確認済みの施策効果のみを加算（確定予測ではありません）</p>
        <div role="tablist" aria-label="全社業績指標" className="inline-flex shrink-0 rounded-full bg-slate-100 p-1">{([['revenue', '売上高'], ['operatingIncome', '営業利益']] as const).map(([key, label]) => <button key={key} role="tab" aria-selected={active === key} onClick={() => onMetricChange(key)} className={`rounded-full px-5 py-2 text-sm font-semibold ${active === key ? 'bg-white text-slate-900 shadow ring-1 ring-slate-300' : 'text-slate-600'}`}>{label}</button>)}</div>
      </div>
      <ChartCard metric={metric} contribution={contribution} fiscalYear={fiscalYear} />
    </section>
  );
}
