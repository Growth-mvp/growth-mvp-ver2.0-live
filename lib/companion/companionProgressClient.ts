/* 進行判定に使うSTAGE2〜4の保存状態を読む（読み取りのみ・AIは呼ばない）。失敗や未ログイン、権限外は null（不明）。 */
import type { PlanProgress, ProgressFacts, Stage2Fact, Stage3Status } from './companionProgressFacts';
import type { ExecutionFacts } from './companionRisk';

export const COMPANION_PROGRESS_CHANGED_EVENT = 'growth:companion-progress-changed';

/** 保存・確定・採用・開始が完了した後に呼ぶ。伴走の進行判定は保存済みの状態を読み直す */
export function notifyCompanionProgressChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(COMPANION_PROGRESS_CHANGED_EVENT));
}

export type ProgressFactsRequest = {
  companyId: string;
  strategyId: string;
  getAccessToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
};

const STAGE2_FACTS: readonly Stage2Fact[] = ['not_confirmed', 'story_missing', 'confirmed'];
const STAGE3_STATUSES: readonly Stage3Status[] = ['not_started', 'in_progress', 'confirmed'];

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function countOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

function plansOf(v: unknown): PlanProgress | null {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const activeProjects = countOf(r.activeProjects);
  const notPlanned = countOf(r.notPlanned);
  const saved = countOf(r.saved);
  const adopted = countOf(r.adopted);
  const started = countOf(r.started);
  if ([activeProjects, notPlanned, saved, adopted, started].some((n) => n === null)) return null;
  return { activeProjects: activeProjects!, notPlanned: notPlanned!, saved: saved!, adopted: adopted!, started: started! };
}

const EXECUTION_KEYS = ['cashShortfalls', 'targetGaps', 'krMissed', 'krUnregistered', 'krAchieved', 'stalledActions', 'planGaps'] as const;

function executionOf(v: unknown): ExecutionFacts | null {
  if (v === null || !v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const out = {} as Record<(typeof EXECUTION_KEYS)[number], number>;
  for (const k of EXECUTION_KEYS) {
    const n = countOf(r[k]);
    if (n === null) return null;
    out[k] = n;
  }
  return out;
}

export async function requestProgressFacts(req: ProgressFactsRequest): Promise<ProgressFacts | null> {
  const doFetch = req.fetchImpl ?? fetch;
  try {
    const token = await req.getAccessToken();
    if (!token) return null;
    const query = new URLSearchParams({ companyId: req.companyId, strategyId: req.strategyId });
    const res = await doFetch(`/api/companion/progress-facts?${query.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { stage2?: unknown; stage2Pending?: unknown; stage3?: unknown; plans?: unknown; execution?: unknown };
    if (!oneOf(data.stage2, STAGE2_FACTS) || typeof data.stage2Pending !== 'boolean' || !oneOf(data.stage3, STAGE3_STATUSES)) return null;
    if (data.plans !== null && plansOf(data.plans) === null) return null;
    if (data.execution !== null && executionOf(data.execution) === null) return null;
    return {
      stage2: data.stage2,
      stage2Pending: data.stage2Pending,
      stage3: data.stage3,
      plans: plansOf(data.plans),
      execution: executionOf(data.execution),
    };
  } catch {
    return null;
  }
}
