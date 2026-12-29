import type { FinanceActualEntry, KRStructured } from '@/types/strategy';

export type RecentUpdateType =
  | 'minutes'
  | 'feedback'
  | 'request'
  | 'finance'
  | 'kpi'
  | 'rating'
  | 'progress'
  | 'comment'
  | 'advice'
  | 'status'
  | 'update';

export type RecentProjectUpdate = {
  departmentId: string;
  departmentName: string;
  projectId: string;
  projectTitle: string;
  okrId: string | null;
  latestUpdateAt: string;
  latestUpdateType: RecentUpdateType;
  latestSummary: string | null;
};

export type ProjectRef = Pick<RecentProjectUpdate, 'departmentId' | 'departmentName' | 'projectId' | 'projectTitle'>;

const SUMMARY_MAX = 72;

function clip(text: string): string {
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}…` : text;
}

function toItem(ref: ProjectRef, fields: Pick<RecentProjectUpdate, 'okrId' | 'latestUpdateAt' | 'latestUpdateType' | 'latestSummary'>): RecentProjectUpdate {
  return {
    departmentId: ref.departmentId,
    departmentName: ref.departmentName,
    projectId: ref.projectId,
    projectTitle: ref.projectTitle,
    ...fields,
  };
}

export function isWithinSince(iso: unknown, sinceMs: number): iso is string {
  if (typeof iso !== 'string') return false;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms >= sinceMs;
}

export function latestUpdatesPerProject(items: readonly RecentProjectUpdate[], limit: number): RecentProjectUpdate[] {
  const latest = new Map<string, RecentProjectUpdate>();
  for (const item of items) {
    const key = `${item.departmentId}|${item.projectId}`;
    const current = latest.get(key);
    if (!current || Date.parse(item.latestUpdateAt) > Date.parse(current.latestUpdateAt)) latest.set(key, item);
  }
  return [...latest.values()]
    .sort((a, b) => Date.parse(b.latestUpdateAt) - Date.parse(a.latestUpdateAt))
    .slice(0, limit);
}

export function canViewMeeting(input: { userId: string; canManage: boolean; participantIds: readonly string[] }): boolean {
  return input.canManage || input.participantIds.includes(input.userId);
}

export function meetingSummary(minutes: unknown): string | null {
  if (!minutes || typeof minutes !== 'object') return null;
  const record = minutes as Record<string, unknown>;
  for (const key of ['decisions', 'progress', 'nextActions']) {
    const value = record[key];
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (text) return clip(text);
  }
  return null;
}

export function financeActualUpdates(
  ref: ProjectRef,
  actuals: readonly FinanceActualEntry[] | undefined,
  sinceMs: number,
): RecentProjectUpdate[] {
  return (actuals ?? [])
    .filter((entry) => isWithinSince(entry.recordedAt, sinceMs))
    .map((entry) => toItem(ref, {
      okrId: null,
      latestUpdateAt: entry.recordedAt,
      latestUpdateType: 'finance',
      latestSummary: `${entry.ym} の財務実績`,
    }));
}

export function krActualUpdates(
  ref: ProjectRef,
  krs: readonly KRStructured[] | undefined,
  sinceMs: number,
): RecentProjectUpdate[] {
  return (krs ?? []).flatMap((kr) => {
    const actual = kr.actual;
    if (!actual || !isWithinSince(actual.recordedAt, sinceMs)) return [];
    const label = kr.label?.trim() || 'KR';
    return [toItem(ref, {
      okrId: null,
      latestUpdateAt: actual.recordedAt,
      latestUpdateType: 'kpi',
      latestSummary: clip(`${label}：${actual.value}`),
    })];
  });
}
