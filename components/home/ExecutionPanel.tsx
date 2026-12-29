'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useStage6Data } from '@/components/stage6/hooks/useStage6Data';
import { stage6PlanDepartments } from '@/lib/cascade/projectLifecycle';
import { PerformanceBarChart } from '@/components/stage6/PerformanceBarChart';
import { useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import type { Department, FinanceBSRow, FinancePLRow } from '@/types/strategy';
import { buildFinanceOutlook } from '@/utils/stage6/financeOutlook';
import { readStoredFinancePlan } from '@/utils/stage6/financePlanSnapshot';
import { planActualProjectsOf } from '@/utils/stage6/planActualComparison';
import { performanceViewOf, type PerformanceMetric } from '@/utils/stage6/performanceView';
import { safeGetSession } from '@/utils/supabase/client';
import type { RecentProjectUpdate } from '@/lib/stage5/recentProjectUpdates';

const EMPTY_DEPARTMENTS: Department[] = [];
const EMPTY_PL: FinancePLRow[] = [];
const EMPTY_BS: FinanceBSRow[] = [];
const NOW_YEAR = new Date().getFullYear();

type ProjectUpdateItem = RecentProjectUpdate;

type ExecutionSummary = {
  totalOkrs: number;
  checkedOkrs7d: number;
  uncheckedOkrs7d: number;
  checkInRate: number | null;
  staleProjects: Array<{
    departmentId: string;
    departmentName: string;
    projectId: string;
    projectTitle: string;
    uncheckedOkrCount: number;
    lastCheckinAt: string | null;
  }>;
  recentProjectUpdates: ProjectUpdateItem[];
};

function formatUpdateType(type: ProjectUpdateItem['latestUpdateType']) {
  switch (type) {
    case 'minutes':
      return '議事録を共有';
    case 'feedback':
      return 'フィードバック';
    case 'request':
      return '協力依頼';
    case 'finance':
      return '財務実績を登録';
    case 'kpi':
      return 'KPI・KR実績を登録';
    case 'progress':
      return '進捗更新';
    case 'comment':
      return 'コメント追加';
    case 'rating':
      return '評価更新';
    case 'advice':
      return 'アドバイス追加';
    case 'status':
      return '状態更新';
    default:
      return '更新あり';
  }
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '日時不明';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '日時不明';
  return new Intl.DateTimeFormat('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const stageBtnClass =
  'inline-flex items-center rounded-xl border border-zinc-300 ' +
  'bg-white px-6 py-3 hover:bg-zinc-100 transition-colors ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-2';

type OrgAlignmentSummary = {
  sourceCaseCount: number;
  topicCount: number;
  counts: {
    published: number;
    inAlignment: number;
    actionPlanned: number;
    reflected: number;
    closed: number;
    strategyReflectionCandidates: number;
  };
  topTopics: Array<{
    id: string;
    title: string;
    priorityScore: number;
    status: string;
    announcementText: string | null;
    announcementUpdatedAt: string | null;
    relatedCaseCount: number;
  }>;
  latestGeneratedAt: string | null;
};

export default function ExecutionPanel() {
  // 初期データ読込の副作用を維持するため呼び出しを残す（表示にはSTAGE6の財務試算を使う）
  useStage6Data('base');
  const companyId = useUserStore((s) => s.companyId);
  const membershipVerified = useUserStore((s) => s.membershipVerified);
  const strategyCompanyId = useStrategyStore((s: StrategyState) => s.companyId ?? null);
  const financePL = useStrategyStore((s: StrategyState) => (Array.isArray(s.financePL) ? s.financePL : EMPTY_PL));
  const financeBS = useStrategyStore((s: StrategyState) => (Array.isArray(s.financeBS) ? s.financeBS : EMPTY_BS));
  const departments = useStrategyStore((s: StrategyState) =>
    Array.isArray(s.departments) ? s.departments : EMPTY_DEPARTMENTS,
  );
  const fiscalYearEnd = useStrategyStore((s: StrategyState) => s.fiscalYearEnd);
  const companyTargets = useStrategyStore((s: StrategyState) => s.companyTargets);
  const storedFinancePlan = useStrategyStore(
    (s: StrategyState) => (s.csvFinanceData as Record<string, unknown> | undefined)?.financePlanAssumptions,
  );

  const [summary, setSummary] = useState<ExecutionSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedMap, setDismissedMap] = useState<Record<string, true>>({});
  const [orgAlignmentSummary, setOrgAlignmentSummary] = useState<OrgAlignmentSummary | null>(null);
  const [orgAlignmentError, setOrgAlignmentError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem('home:stage5:dismissed');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        setDismissedMap(parsed as Record<string, true>);
      }
    } catch {}
  }, []);

  useEffect(() => {
    setSummary(null);
    setError(null);
    if (!companyId || !membershipVerified) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      try {
        const sessionRes = await safeGetSession();
        if (cancelled) return;
        if (!sessionRes.ok || !sessionRes.data.session?.access_token) {
          setError('認証トークンが取得できません');
          return;
        }

        const apiRes = await fetch(`/api/stage5/execution-summary?companyId=${encodeURIComponent(companyId)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${sessionRes.data.session.access_token}`,
          },
          cache: 'no-store',
        });
        if (cancelled) return;

        if (!apiRes.ok) {
          const errData = await apiRes.json().catch(() => ({}));
          if (cancelled) return;
          setError(errData.error || `API error: ${apiRes.status}`);
          return;
        }

        const data = await apiRes.json();
        if (cancelled) return;
        if (data.ok && data.data) {
          setSummary(data.data);
        } else {
          setError(data.error || 'Failed to fetch execution summary');
        }
      } catch (e) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(`Failed to fetch data: ${msg}`);
        console.error('[ExecutionPanel] error:', e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [companyId, membershipVerified]);

  // Fetch org-alignment summary for organization transformation card
  // Refetch when companyId changes (e.g. company switch) and clear previous state
  useEffect(() => {
    const run = async () => {
      // Clear previous state when company changes
      setOrgAlignmentError(null);
      setOrgAlignmentSummary(null);

      if (!companyId) {
        setOrgAlignmentError('会社情報が確認できません');
        return;
      }
      if (!membershipVerified) return;

      try {
        const sessionRes = await safeGetSession();
        if (!sessionRes.ok || !sessionRes.data.session?.access_token) {
          setOrgAlignmentError('認証トークンが取得できません');
          return;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);

        const apiRes = await fetch(`/api/org-alignment/shared/summary?companyId=${encodeURIComponent(companyId)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${sessionRes.data.session.access_token}`,
          },
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!apiRes.ok) {
          const errData = await apiRes.json().catch(() => ({}));
          setOrgAlignmentError(errData.error || `API error: ${apiRes.status}`);
          return;
        }

        const data = await apiRes.json();
        if (data && data.counts !== undefined) {
          setOrgAlignmentSummary(data);
          setOrgAlignmentError(null);
        } else {
          setOrgAlignmentError(data?.error || 'Failed to fetch org alignment summary');
        }
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') {
          console.log('[ExecutionPanel-orgAlignment] Request cancelled (company switched)');
          return;
        }
        const msg = e instanceof Error ? e.message : String(e);
        setOrgAlignmentError(`Failed to fetch data: ${msg}`);
        console.error('[ExecutionPanel-orgAlignment] error:', e);
      }
    }
    run();
  }, [companyId, membershipVerified]);

  const recentProjectUpdates = useMemo(() => {
    const items = summary?.recentProjectUpdates ?? [];
    const filtered = items.filter((item) => {
      const key = `${item.departmentId}:${item.projectId}:${item.latestUpdateAt}`;
      const isDismissed = !!dismissedMap[key];
      if (isDismissed) {
        console.log('[ExecutionPanel-dismiss-filter] dismissed:', {
          projectId: item.projectId,
          latestUpdateAt: item.latestUpdateAt,
          key,
        });
      }
      return !isDismissed;
    });

    console.log('[ExecutionPanel-recentProjectUpdates]', {
      totalFromAPI: items.length,
      afterDismissFilter: filtered.length,
      dismissedMapSize: Object.keys(dismissedMap).length,
      sampleAPItems: items.slice(0, 2).map(item => ({
        projectId: item.projectId,
        latestUpdateAt: item.latestUpdateAt,
        latestUpdateType: item.latestUpdateType,
      })),
    });

    return filtered;
  }, [summary?.recentProjectUpdates, dismissedMap]);

  const dismissUpdate = (item: ProjectUpdateItem) => {
    if (typeof window === 'undefined') return;
    const key = `${item.departmentId}:${item.projectId}:${item.latestUpdateAt}`;
    setDismissedMap((prev) => {
      if (prev[key]) return prev;
      const next = { ...prev, [key]: true as const };
      try {
        window.localStorage.setItem('home:stage5:dismissed', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const plannedDepartments = useMemo(() => stage6PlanDepartments(departments) as Department[], [departments]);

  const [perfMetric, setPerfMetric] = useState<PerformanceMetric>('REVENUE');

  const stage6Perf = useMemo(() => {
    const stored = readStoredFinancePlan(storedFinancePlan, strategyCompanyId);
    const outlook = buildFinanceOutlook({
      financePL,
      financeBS,
      departments: plannedDepartments,
      fiscalYearEnd,
      companyTargets,
      domain: stored.kind === 'OK' ? stored.domain : null,
      currentYear: NOW_YEAR,
    });
    const actualYear = outlook.baselinePlan.years.find((y) => y.kind === 'ACTUAL');
    const current = actualYear
      ? { fiscalYear: actualYear.year, revenueYen: actualYear.revenue.value, operatingIncomeYen: actualYear.operatingIncome.value }
      : null;
    return {
      outlook,
      current,
      projects: planActualProjectsOf(plannedDepartments, fiscalYearEnd),
    };
  }, [financePL, financeBS, plannedDepartments, fiscalYearEnd, companyTargets, storedFinancePlan, strategyCompanyId]);

  const perfView = useMemo(
    () =>
      performanceViewOf({
        metric: perfMetric,
        now: new Date(),
        fiscalYearEnd,
        current: stage6Perf.current,
        target: stage6Perf.outlook.target,
        trialYears: stage6Perf.outlook.effectTrial.years,
        projects: stage6Perf.projects,
      }),
    [stage6Perf, perfMetric, fiscalYearEnd],
  );

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 xl:dark:bg-neutral-900/40 xl:dark:border-neutral-800">
        <div className="flex items-center gap-3">
          <Link href="/execution" className={stageBtnClass}>
            <div className="min-w-0">
              <div className="text-[15px] font-medium text-zinc-900">STAGE5｜どうやって前に進めるか</div>
              <div className="text-[12px] font-normal text-neutral-500">実行支援</div>
            </div>
          </Link>
          <div className="text-sm font-medium">最近動きのあったプロジェクト</div>
        </div>

        <div className="mt-3 rounded-xl bg-white p-3 ring-1 ring-neutral-200/60 xl:dark:bg-neutral-950 xl:dark:ring-neutral-800">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-neutral-700 xl:dark:text-neutral-200">直近7日の更新</div>
              <div className="mt-1 text-[12px] leading-5 text-neutral-500">
                確定した議事録、フィードバック、協力依頼、財務実績・KPI実績の登録など、変化があった案件だけを表示します。
              </div>
            </div>
            <Link
              href="/execution"
              className="shrink-0 text-xs font-medium text-neutral-600 underline-offset-4 hover:underline xl:dark:text-neutral-300"
            >
              STAGE5を開く
            </Link>
          </div>

          <div className="mt-3 space-y-2">
            {loading ? (
              <div className="text-xs text-neutral-500">集計中…</div>
            ) : error ? (
              <div className="text-xs text-danger">{error}</div>
            ) : recentProjectUpdates.length === 0 ? (
              <div className="rounded-lg bg-neutral-50 px-3 py-3 text-xs leading-5 text-neutral-500 xl:dark:bg-neutral-900/40">
                直近の更新はありません。進捗・コメント・協力要請などの更新があると、ここに表示されます。
              </div>
            ) : (
              recentProjectUpdates.map((item) => (
                <div
                  key={`${item.departmentId}-${item.projectId}-${item.latestUpdateAt}`}
                  className="flex items-center justify-between gap-3 rounded-lg bg-neutral-50 px-3 py-3 xl:dark:bg-neutral-900/40"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs text-neutral-500">{item.departmentName}</div>
                    <div className="truncate text-sm font-medium text-neutral-900 xl:dark:text-white">
                      {item.projectTitle}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-500">
                      <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-neutral-200 xl:dark:bg-neutral-950 xl:dark:ring-neutral-800">
                        {formatUpdateType(item.latestUpdateType)}
                      </span>
                      <span>{formatDateTime(item.latestUpdateAt)}</span>
                    </div>
                    {item.latestSummary ? (
                      <div className="mt-1 truncate text-[11px] text-neutral-500">{item.latestSummary}</div>
                    ) : null}
                  </div>
                  <Link
                    href={`/execution?${new URLSearchParams({
                      ...(item.okrId ? { okrId: item.okrId } : {}),
                      projectId: item.projectId,
                      departmentId: item.departmentId,
                    }).toString()}`}
                    onClick={() => dismissUpdate(item)}
                    className="shrink-0 rounded-xl bg-accent-action px-3 py-2 text-[13px] font-medium text-white hover:bg-accent-hover xl:dark:bg-white xl:dark:text-neutral-900"
                  >
                    開く
                  </Link>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 xl:dark:bg-neutral-900/40 xl:dark:border-neutral-800">
        <div className="flex items-center gap-3">
          <Link href="/stage6" className={stageBtnClass}>
            <div className="min-w-0">
              <div className="text-[15px] font-medium text-zinc-900">STAGE6｜成果を確かめる</div>
              <div className="text-[12px] font-normal text-neutral-500">業績シミュレーション</div>
            </div>
          </Link>
        </div>

        <div className="mt-4 px-1">
          <PerformanceBarChart view={perfView} onMetricChange={setPerfMetric} compact />
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 xl:dark:bg-neutral-900/40 xl:dark:border-neutral-800">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/org-transformation/shared" className={stageBtnClass}>
              <span className="text-[15px] font-semibold text-neutral-900">組織変革・全社すり合わせルーム</span>
            </Link>
            <div className="text-sm font-medium">全社論点・STAGE3/4還流状況</div>
          </div>
          <Link
            href="/org-transformation/shared"
            className="shrink-0 text-xs font-medium text-neutral-600 underline-offset-4 hover:underline xl:dark:text-neutral-300"
          >
            全社共有を開く
          </Link>
        </div>

        <div className="mt-3 text-xs leading-5 text-neutral-600 xl:dark:text-neutral-400">
          現場の違和感をAIが共通論点に整理し、すり合わせ結果をSTAGE3/4へ還流します。
        </div>

        {orgAlignmentError ? (
          <div className="mt-3 rounded-lg bg-white px-3 py-2 text-xs text-neutral-500 ring-1 ring-neutral-200/60 xl:dark:bg-neutral-950 xl:dark:ring-neutral-800">
            全社共有データを取得できませんでした
          </div>
        ) : orgAlignmentSummary ? (
          <>
            {orgAlignmentSummary.topTopics.length > 0 ? (
              <>
                {/* 主要論点の表示 */}
                <div className="mt-3 rounded-xl bg-white p-4 ring-1 ring-neutral-200/60 xl:dark:bg-neutral-950 xl:dark:ring-neutral-800">
                  <div className="text-sm font-medium text-neutral-600 xl:dark:text-neutral-400">会社として確認中の論点</div>
                  <div className="mt-2">
                    <div className="text-base font-semibold text-neutral-900 xl:dark:text-white">
                      {orgAlignmentSummary.topTopics[0].title}
                    </div>
                    {orgAlignmentSummary.topTopics[0].announcementText && (
                      <div className="mt-3 rounded-lg bg-blue-50 p-3 xl:dark:bg-blue-950/40">
                        <p className="text-xs font-semibold text-blue-900 xl:dark:text-blue-200">運営からのお知らせ</p>
                        <p className="mt-1 text-xs leading-5 text-blue-800 xl:dark:text-blue-100">
                          {orgAlignmentSummary.topTopics[0].announcementText}
                        </p>
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-neutral-600 xl:dark:text-neutral-400">
                      <span className="font-medium">
                        現在：
                        {orgAlignmentSummary.topTopics[0].status === 'published'
                          ? '未対応'
                          : orgAlignmentSummary.topTopics[0].status === 'in_alignment'
                          ? 'すり合わせ中'
                          : '対応済み'}
                      </span>
                      <span>関連する声：{orgAlignmentSummary.topTopics[0].relatedCaseCount}件</span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="mt-3 rounded-lg bg-white px-4 py-3 text-xs text-neutral-600 ring-1 ring-neutral-200/60 xl:dark:bg-neutral-950 xl:dark:text-neutral-400 xl:dark:ring-neutral-800">
                現在共有中の全社論点はありません
              </div>
            )}

            {/* 補助的な件数情報 */}
            {orgAlignmentSummary.topicCount > 0 && (
              <div className="mt-3 text-xs text-neutral-600 xl:dark:text-neutral-400">
                <span className="font-medium text-neutral-700 xl:dark:text-neutral-300">
                  全社: {orgAlignmentSummary.counts.published}件
                </span>
                <span className="mx-1">·</span>
                <span>すり合わせ中: {orgAlignmentSummary.counts.inAlignment}件</span>
                <span className="mx-1">·</span>
                <span>方針決定済み: {orgAlignmentSummary.counts.actionPlanned}件</span>
              </div>
            )}
          </>
        ) : (
          <div className="mt-3 rounded-lg bg-white px-3 py-2 text-xs text-neutral-500 ring-1 ring-neutral-200/60 xl:dark:bg-neutral-950 xl:dark:ring-neutral-800">
            集計中…
          </div>
        )}
      </div>
    </div>
  );
}
