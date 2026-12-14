'use client';

import type { Achievement, PerformanceBar, PerformanceBarId, PerformanceMetric, PerformanceView } from '@/utils/stage6/performanceView';
import { METRIC_LABEL } from '@/utils/stage6/performanceView';
import { STAGE6_COLORS as C } from './stage6Palette';

/* 縦棒：上部はラベル用の余白、下部は名前と対象年度の余白。ゼロ基準線と棒は同じ座標系で描く（底辺を一致させる） */
const LABEL_SPACE = 22;
const LABEL_BOTTOM = 46;
const PLOT_HEIGHT = 124;

const BAR_COLOR: Record<PerformanceBarId, string> = {
  COMPANY_CURRENT: C.baseline,
  COMPANY_TARGET: C.plan,
  PROJECT_TARGET: C.baseline,
  PROJECT_ACTUAL: C.actual,
};

export function formatBarMillion(yen: number): string {
  const m = yen / 1_000_000;
  return m.toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

const signedText = (yen: number) => (yen < 0 ? `−${formatBarMillion(Math.abs(yen))}` : formatBarMillion(yen));

function BarPlot({ bars, compact }: { bars: PerformanceBar[]; compact: boolean }) {
  const values = bars.flatMap((b) => (b.yen === null ? [] : [b.yen]));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const range = max - min || 1;
  const yOf = (v: number) => LABEL_SPACE + ((max - v) / range) * PLOT_HEIGHT;
  const zeroY = yOf(0);
  const height = LABEL_SPACE + PLOT_HEIGHT + LABEL_BOTTOM;
  const gap = compact ? 'gap-1.5' : 'gap-3 sm:gap-6';

  const groups = bars.reduce<{ group: 'COMPANY' | 'PROJECT'; count: number }[]>((acc, b) => {
    const last = acc[acc.length - 1];
    if (last && last.group === b.group) last.count += 1;
    else acc.push({ group: b.group, count: 1 });
    return acc;
  }, []);

  return (
    <div className="w-full">
      <div className={`mb-2 flex text-[11px] font-medium ${gap}`} style={{ color: C.muted }}>
        {groups.map((g, i) => (
          <div key={`${g.group}-${i}`} className="min-w-0 pb-1 text-center" style={{ flex: g.count, borderBottom: `1px solid ${C.border}` }}>
            {g.group === 'COMPANY' ? '全社' : 'プロジェクト'}
          </div>
        ))}
      </div>
      <div className="relative w-full" style={{ height }}>
        <div className="absolute inset-x-0 h-px" style={{ top: zeroY, background: `${C.muted}55` }} aria-hidden />
        <div className={`absolute inset-0 flex items-stretch ${gap}`}>
          {bars.map((bar, i) => {
            const startsProject = bar.group === 'PROJECT' && i > 0 && bars[i - 1].group === 'COMPANY';
            return (
              <div
                key={bar.id}
                className={`relative min-w-0 flex-1 rounded-xl transition-colors hover:bg-[#F5F5F7] ${startsProject ? 'ml-2 pl-3 sm:ml-3 sm:pl-6' : ''}`}
                style={startsProject ? { borderLeft: `1px solid ${C.border}` } : undefined}
              >
                {bar.yen !== null && bar.yen !== 0 && (
                  <div
                    className={`absolute left-1/2 -translate-x-1/2 ${compact ? 'w-[52%]' : 'w-[58%]'}`}
                    style={{
                      top: Math.min(zeroY, yOf(bar.yen)),
                      height: Math.max(2, Math.abs(yOf(bar.yen) - zeroY)),
                      backgroundColor: BAR_COLOR[bar.id],
                      borderRadius: compact
                        ? bar.yen > 0 ? '10px 10px 0 0' : '0 0 10px 10px'
                        : bar.yen > 0 ? '8px 8px 0 0' : '0 0 8px 8px',
                    }}
                  />
                )}
                {bar.yen !== null && (
                  <div
                    className="absolute inset-x-0 text-center text-[13px] font-semibold tabular-nums"
                    style={{ color: C.text, top: bar.yen >= 0 ? yOf(bar.yen) - LABEL_SPACE + 2 : yOf(bar.yen) + 4 }}
                  >
                    {signedText(bar.yen)}
                  </div>
                )}
                {bar.yen === null && (
                  <div className="absolute inset-x-1 text-center text-[11px] leading-4" style={{ top: zeroY - 34, color: C.muted }}>
                    {bar.unknownText ?? '未算定'}
                  </div>
                )}
                <div className="absolute inset-x-0 px-0.5 text-center" style={{ top: height - LABEL_BOTTOM + 8 }}>
                  <div className="text-[12px] font-medium leading-4" style={{ color: C.text }}>{bar.label}</div>
                  <div className="mt-0.5 whitespace-nowrap text-[10px] leading-4" style={{ color: C.muted }}>{bar.periodLabel}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function AchievementText({ a }: { a: Achievement }) {
  if (a.pct === null) return <span className="text-[13px] font-medium" style={{ color: C.muted }}>{a.text}</span>;
  return (
    <span className="text-lg font-semibold tabular-nums" style={{ color: C.text }}>
      {a.pct.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}
      <span className="ml-0.5 text-xs font-medium" style={{ color: C.muted }}>%</span>
      {a.reference && <span className="ml-1.5 rounded-full bg-[#EAF3FD] px-1.5 py-0.5 align-middle text-[10px] font-medium text-[#0071E3]">参考</span>}
    </span>
  );
}

const METRIC_ORDER: PerformanceMetric[] = ['REVENUE', 'OPERATING_INCOME'];

export function PerformanceBarChart({
  view,
  onMetricChange,
  compact = false,
  projectPeriods,
  onPeriodChange,
}: {
  view: PerformanceView;
  onMetricChange: (metric: PerformanceMetric) => void;
  /** トップ画面用：余白と文字を詰める */
  compact?: boolean;
  projectPeriods?: { year: number; label: string }[];
  onPeriodChange?: (year: number) => void;
}) {
  const cur = view.current;
  const yenText = (yen: number | null, unknown: string | null) =>
    yen === null
      ? <span className="text-[13px] font-medium" style={{ color: C.muted }}>{unknown ?? '未算定'}</span>
      : <span className="text-lg font-semibold tabular-nums" style={{ color: C.text }}>{formatBarMillion(yen)}</span>;

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="指標の切り替え" className="inline-flex rounded-full p-1" style={{ background: '#E8E8ED' }}>
          {METRIC_ORDER.map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={view.metric === m}
              onClick={() => onMetricChange(m)}
              className="rounded-full px-4 py-1.5 text-sm font-medium transition-colors"
              style={view.metric === m ? { background: '#FFFFFF', color: C.text, boxShadow: '0 1px 3px rgba(0,0,0,0.12)' } : { color: C.muted }}
            >
              {METRIC_LABEL[m]}
            </button>
          ))}
        </div>
        {projectPeriods && (projectPeriods.length ? (
          <select
            value={view.currentFiscalYear ?? ''}
            aria-label="対象年度"
            onChange={(e) => onPeriodChange?.(Number(e.target.value))}
            className="w-auto rounded-lg bg-white py-1 pl-2 pr-8 text-xs"
            style={{ border: `1px solid ${C.border}`, color: C.text }}
          >
            {projectPeriods.map(({ year, label }) => <option value={year} key={year}>{label}</option>)}
          </select>
        ) : <span className="text-xs" style={{ color: C.muted }}>決算月未設定</span>)}
        <span className="text-[11px]" style={{ color: C.muted }}>単位：百万円</span>
      </div>

      <div role="img" aria-label={`${METRIC_LABEL[view.metric]}の${projectPeriods ? 'プロジェクト増分' : '全社とプロジェクトの成果'}`} className="min-w-0 overflow-x-auto">
        <div className="min-w-[300px]">
          <BarPlot bars={view.bars} compact={compact} />
        </div>
      </div>

      {!compact && !projectPeriods && (
        <div className="border-t pt-4" style={{ borderColor: C.border }}>
          <div className="mb-2 text-[11px]" style={{ color: C.muted }}>
            当会計年度（{cur.periodLabel}）のプロジェクト　単位：百万円
          </div>
          <div className="grid grid-cols-3 gap-3 text-left">
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: C.muted }}>目標</div>
              <div className="mt-0.5">{yenText(cur.targetYen, cur.targetUnknownText)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: C.muted }}>実績{cur.actualNote ? '（参考）' : ''}</div>
              <div className="mt-0.5">{yenText(cur.actualYen, cur.actualUnknownText)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: C.muted }}>達成率</div>
              <div className="mt-0.5">
                {cur.achievement.pct === null ? (
                  <span className="text-[12px] font-medium leading-snug" style={{ color: C.muted }}>{cur.achievement.text}</span>
                ) : (
                  <AchievementText a={cur.achievement} />
                )}
              </div>
            </div>
          </div>
          {cur.outsidePlanYen != null && <div className="mt-2 text-[11px]" style={{ color: C.muted }}>うち計画期間外 {formatBarMillion(cur.outsidePlanYen)}。達成率には含めません。</div>}
          {cur.actualNote && <div className="mt-2 text-[11px]" style={{ color: C.muted }}>実績：{cur.actualNote}。確定した達成率ではありません。</div>}
        </div>
      )}
    </div>
  );
}
