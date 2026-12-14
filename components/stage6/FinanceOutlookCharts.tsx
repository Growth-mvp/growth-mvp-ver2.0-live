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
import { STAGE6_COLORS as C } from './stage6Palette';

const millionText = (v: number | null) => (v === null ? '未算定' : formatMil(v * 1_000_000));
const signedMillionText = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatMil(Math.abs(v) * 1_000_000)}`;
const TOOLTIP_STYLE = { background: '#FFFFFF', border: `1px solid ${C.border}`, borderRadius: 12, boxShadow: '0 6px 20px rgba(0,0,0,0.06)', fontSize: 13, color: C.text };

export type ContributionRow = Pick<ProjectPerformanceRow, 'targetYen' | 'targetLabel' | 'actualYen' | 'actualLabel' | 'actualNote' | 'comparableActualYen' | 'outsidePlanYen' | 'achievement'>;

function ContributionStrip({ fiscalYear, contribution }: { fiscalYear: number | null; contribution: ContributionRow }) {
  const { targetYen, targetLabel, actualYen, actualLabel, actualNote, comparableActualYen, outsidePlanYen, achievement } = contribution;
  const diff = targetYen !== null && comparableActualYen != null && !actualNote ? comparableActualYen - targetYen : null;
  const cells = [
    { label: '年度計画', value: targetYen === null ? null : formatBarMillion(targetYen), fallback: targetLabel ?? '未算定', note: null },
    { label: '年度実績', value: actualYen === null ? null : formatBarMillion(actualYen), fallback: actualLabel ?? '未登録', note: [actualNote, outsidePlanYen != null ? `うち計画期間外 ${formatBarMillion(outsidePlanYen)}` : null].filter(Boolean).join(' ／ ') || null },
    {
      label: '計画との差',
      value: diff === null ? null : `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${formatBarMillion(Math.abs(diff))}`,
      fallback: targetYen === null ? (targetLabel ?? '未算定') : (actualNote ?? actualLabel ?? '比較対象なし'),
      note: null,
    },
    {
      label: '計画期間内の達成率',
      value: achievement.pct === null ? null : `${achievement.pct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%`,
      fallback: achievement.text ?? '—',
      note: achievement.reference ? '参考' : null,
    },
  ];
  return (
    <div className="space-y-3 border-t pt-5" style={{ borderColor: C.border }}>
      <p className="text-xs font-medium" style={{ color: C.muted }}>プロジェクト貢献額{fiscalYear !== null ? `（${fiscalYear}年度）` : ''}・単位：百万円</p>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        {cells.map((cell) => (
          <div key={cell.label}>
            <div className="text-xs" style={{ color: C.muted }}>{cell.label}</div>
            <div className="mt-1 text-lg font-medium tabular-nums" style={{ color: C.text }}>
              {cell.value ?? <span className="text-sm font-normal" style={{ color: C.muted }}>{cell.fallback}</span>}
            </div>
            {cell.note && <div className="text-[11px]" style={{ color: C.muted }}>{cell.note}</div>}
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
  const finalPlan = data.at(-1)?.plan ?? null;
  const planBelowTarget = metric.targetInRange && metric.targetMil !== null && finalPlan !== null && finalPlan < metric.targetMil;
  const finalPlanLabel = ({ x, y, value, index }: { x?: number | string; y?: number | string; value?: unknown; index?: number }) => {
    const px = Number(x);
    const py = Number(y);
    if (index !== finalIndex || typeof value !== 'number' || !Number.isFinite(px) || !Number.isFinite(py)) return null;
    return (
      <text x={px} y={planBelowTarget ? py + 22 : py - 12} textAnchor="middle" fontSize={14} fontWeight={600} fill={C.actual}>
        {formatMil(value * 1_000_000)}
      </text>
    );
  };
  const improvedYears = metric.points.filter((p) => p.kind === 'FORECAST' && (p.improvementMil ?? 0) !== 0);
  return (
    <div className="min-w-0 rounded-2xl p-6" style={{ background: C.surface }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-base font-semibold" style={{ color: C.text }}>{metric.label}の見通し</h4>
        <span className="text-xs" style={{ color: C.muted }}>単位：百万円</span>
      </div>
      <p className="mt-1 text-xl font-semibold tracking-tight" style={{ color: C.text }}>{metric.headline}</p>
      {metric.targetMil !== null && (
        <p className="mt-1 text-xs" style={{ color: C.muted }}>
          最終年度目標の水準 {formatMil(metric.targetMil * 1_000_000)} 百万円
          {metric.targetFiscalYear !== null ? `（${metric.targetFiscalYear}年度）` : ''}。途中年度の正式な経営目標ではありません
        </p>
      )}
      <div className="mt-4 h-72" role="img" aria-label={`${metric.label}の経年グラフ`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 24, right: 24, left: 4, bottom: 4 }}>
            <CartesianGrid vertical={false} stroke={C.border} strokeOpacity={0.7} />
            <XAxis dataKey="name" tick={{ fontSize: 13, fill: C.muted }} tickLine={false} axisLine={false} />
            <YAxis tick={{ fontSize: 12, fill: C.muted }} width={56} tickLine={false} axisLine={false} domain={['auto', 'auto']} />
            <Tooltip cursor={{ fill: C.surface }} contentStyle={TOOLTIP_STYLE} formatter={(v) => (typeof v === 'number' ? formatMil(v * 1_000_000) : '未算定')} />
            <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 13, color: C.text }} />
            {metric.targetInRange && metric.targetMil !== null && (
              <ReferenceLine
                y={metric.targetMil}
                stroke={C.muted}
                strokeDasharray="6 4"
                strokeWidth={1.5}
                ifOverflow="extendDomain"
                label={{
                  value: `最終年度目標 ${formatMil(metric.targetMil * 1_000_000)}百万円（${metric.targetFiscalYear}年度の水準）`,
                  position: 'insideTopRight',
                  fill: C.muted,
                  fontSize: 12,
                }}
              />
            )}
            <Bar dataKey="baseline" name="既存事業の見通し" stackId="outlook" fill={C.baseline} radius={[4, 4, 0, 0]} />
            <Bar dataKey="improvement" name="プロジェクト計画" stackId="outlook" fill={C.plan} radius={[4, 4, 0, 0]} legendType={metric.breakdown ? 'circle' : 'none'} />
            <Bar dataKey="actual" name="直近決算実績" stackId="outlook" fill={C.actual} radius={[4, 4, 0, 0]}>
              <LabelList
                dataKey="actual"
                position="top"
                formatter={(v: unknown) => (typeof v === 'number' ? formatMil(v * 1_000_000) : '')}
                fontSize={13}
                fontWeight={600}
                fill={C.actual}
              />
            </Bar>
            <Line type="linear" dataKey="plan" name="業績見通し" stroke={C.actual} strokeWidth={2.5} dot={{ r: 3.5, fill: C.actual, stroke: '#FFFFFF', strokeWidth: 1.5 }} connectNulls={false} isAnimationActive={false}>
              <LabelList dataKey="plan" content={finalPlanLabel} />
            </Line>
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {contribution && <div className="mt-5"><ContributionStrip fiscalYear={fiscalYear} contribution={contribution} /></div>}
      {improvedYears.length > 0 && (
        <details className="mt-4 text-xs" style={{ color: C.text }}>
          <summary className="cursor-pointer font-medium">年度別の計算内訳</summary>
          <ul className="mt-2 space-y-1">
            {improvedYears.map((p) => (
              <li key={p.fiscalYear}>
                {p.fiscalYear}年：既存 {millionText(p.baselineMil)} ＋ 確認済みの改善 {signedMillionText(p.improvementMil ?? 0)} ＝ 算定済み分の参考値{' '}
                {millionText(p.referenceMil)}（百万円）
              </li>
            ))}
            <li style={{ color: C.muted }}>参考値は、未算定の項目（売上増加の営業利益など）を含みません。全体の確定見通しではありません。</li>
          </ul>
        </details>
      )}
      {metric.unknownYears.length > 0 && (
        <div className="mt-3 text-xs" style={{ color: C.text }}>
          <p>
            未算定：{metric.unknownYears.map((y) => `${y}年`).join('、')}（線を描いていません。0としては扱いません）
          </p>
          {metric.unknownReasons.map((r) => (
            <p key={r} className="mt-0.5" style={{ color: C.muted }}>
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
    <section aria-label="売上高と営業利益の経年グラフ" className="space-y-5">
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
        {[
          ['直近決算実績', latest?.baselineMil ?? null],
          ['最終年度の経営目標', metric.targetMil],
          ['最終年度の業績見通し', finalPoint?.planMil ?? null],
        ].map(([label, value]) => (
          <div key={String(label)}>
            <div className="text-sm" style={{ color: C.muted }}>{label}</div>
            <div className="mt-1 text-3xl font-semibold tabular-nums" style={{ color: C.text }}>
              {typeof value === 'number' ? formatMil(value * 1_000_000) : '未算定'}
              <span className="ml-1 text-sm font-normal" style={{ color: C.muted }}>百万円</span>
            </div>
            {label === '最終年度の業績見通し' && metric.achievementPct !== null && (
              <div className="mt-1 text-xs" style={{ color: C.muted }}>目標達成見込み {metric.achievementPct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}%</div>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs leading-5" style={{ color: C.muted }}>{charts.basisText}。確認済みの施策効果のみを加算（確定予測ではありません）</p>
        <div role="tablist" aria-label="全社業績指標" className="inline-flex shrink-0 rounded-full p-1" style={{ background: '#E8E8ED' }}>
          {([['revenue', '売上高'], ['operatingIncome', '営業利益']] as const).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={active === key}
              onClick={() => onMetricChange(key)}
              className="rounded-full px-5 py-1.5 text-sm font-medium transition-colors"
              style={active === key ? { background: '#FFFFFF', color: C.text, boxShadow: '0 1px 3px rgba(0,0,0,0.12)' } : { color: C.muted }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <ChartCard metric={metric} contribution={contribution} fiscalYear={fiscalYear} />
    </section>
  );
}
