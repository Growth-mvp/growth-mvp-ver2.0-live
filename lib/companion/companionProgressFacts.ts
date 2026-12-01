/* 伴走の進行判定に使う、保存済みのSTAGE2・3・4の状態（現行の保存先とサーバーの判定関数の結果だけを扱う）。
 * 旧データ構造（planStatus・stage3_strategy_bridge の有無など）は確定や開始の根拠にしない。 */
import { activePlanDepartments } from '@/lib/cascade/projectLifecycle';
import type { ExecutionFacts } from './companionRisk';

export type Stage2Fact = 'unknown' | 'not_confirmed' | 'story_missing' | 'confirmed';
export type Stage3Status = 'unknown' | 'not_started' | 'in_progress' | 'confirmed';

/** 有効な（中止・除外されていない）施策ごとの段階の件数。施策は1件ずつ、未作成・保存・採用・開始のどれか1つに数える */
export type PlanProgress = {
  activeProjects: number;
  notPlanned: number;
  saved: number;
  adopted: number;
  started: number;
};

export type ProgressFacts = {
  stage2: Stage2Fact;
  stage2Pending: boolean;
  stage3: Stage3Status;
  plans: PlanProgress | null;
  /** 実行開始後の状態（STAGE5・6の保存済みデータから計算）。取得できなければ null */
  execution: ExecutionFacts | null;
};

export type Stage3WorkspaceFact = { version: number; state: { status: string; confirmed?: unknown } };

export type PlanRowFact = { project_id: unknown; started: unknown; adopted: unknown; start_info?: unknown };

export function stage3StatusOf(ws: Stage3WorkspaceFact): Stage3Status {
  if (ws.state.status === 'confirmed' && ws.state.confirmed != null) return 'confirmed';
  return ws.version > 0 ? 'in_progress' : 'not_started';
}

export function activeProjectIdsOf(departments: unknown): string[] {
  return activePlanDepartments(departments).flatMap((d) => {
    const projects = Array.isArray(d.projects) ? (d.projects as { id?: unknown }[]) : [];
    return projects.map((p) => String(p?.id ?? '')).filter((id) => id.length > 0);
  });
}

export function planProgressOf(projectIds: string[], rows: ReadonlyArray<PlanRowFact>): PlanProgress {
  const byProject = new Map<string, PlanRowFact>();
  for (const r of rows) byProject.set(String(r.project_id), r);
  const progress: PlanProgress = { activeProjects: projectIds.length, notPlanned: 0, saved: 0, adopted: 0, started: 0 };
  for (const id of projectIds) {
    const row = byProject.get(id);
    if (!row) progress.notPlanned += 1;
    else if (row.started === true && row.start_info != null) progress.started += 1;
    else if (row.adopted === true) progress.adopted += 1;
    else progress.saved += 1;
  }
  return progress;
}
