import 'server-only';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { planConfirm, type ConfirmPlan } from '@/lib/cascade/stage3Confirm';
import { planInputsOf } from '@/lib/cascade/stage3PlannedDepartments';
import type { WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { findExecutingProjectIds } from '@/lib/server/stage3ProjectReferences';
import { settleLegacySelections } from '@/lib/cascade/stage3Settle';

export type ConfirmPlanOk = Extract<ConfirmPlan, { ok: true }>;
export type ConfirmPlanFailure = Extract<ConfirmPlan, { ok: false }>;

/**
 * 作業版の内容を、保存済みの正式データに当てた確定計画にする（書き込みはしない）。
 * 確定と検証プレビューで同じ計画を使う。
 */
export async function buildConfirmPlan(
  admin: SupabaseClient,
  args: { companyId: string; strategyId: string; state: WorkspaceState; departments: unknown[]; actorUserId: string },
): Promise<
  | { kind: 'ok'; plan: ConfirmPlanOk }
  | { kind: 'failed'; failure: ConfirmPlanFailure }
  | { kind: 'error'; status: number; error: string }
> {
  const { departments } = args;
  const pre = planInputsOf(args.state, departments);
  if (!pre.ok) return { kind: 'error', status: 409, error: pre.error };
  const { changes, adoptions, projectEdits, projectRemovals } = pre.inputs;

  const referencedProjectKeys = new Set<string>();
  if (projectRemovals.length > 0) {
    const executing = await findExecutingProjectIds(admin, {
      companyId: args.companyId,
      strategyId: args.strategyId,
      projectIds: projectRemovals.map((r) => r.projectId),
    });
    if (!executing.ok) return { kind: 'error', status: 503, error: executing.error };
    for (const r of projectRemovals) {
      if (executing.ids.has(r.projectId)) referencedProjectKeys.add(`${r.departmentKey} ${r.projectId}`);
    }
    if (referencedProjectKeys.size > 0) return { kind: 'error', status: 409, error: 'project_referenced' };
  }

  const plan = planConfirm({
    departments,
    changes,
    adoptions,
    projectEdits,
    projectRemovals,
    referencedProjectKeys,
    mintId: () => `p-${randomUUID()}`,
    mintKrId: () => randomUUID(),
    nowIso: new Date().toISOString(),
    actorUserId: args.actorUserId,
  });
  if (!plan.ok) return { kind: 'failed', failure: plan };
  return { kind: 'ok', plan };
}

/** 部門間の分析・調整案の基準にする、確定前の計画の部門データ（作業版を正式データに当てたもの。書き込みはしない） */
export async function plannedDepartmentsOf(
  admin: SupabaseClient,
  args: { companyId: string; strategyId: string; state: WorkspaceState; departments: unknown[]; actorUserId: string },
): Promise<{ ok: true; departments: unknown[] } | { ok: false; status: number; error: string }> {
  const settled = settleLegacySelections(args.state, args.departments).state;
  const built = await buildConfirmPlan(admin, { ...args, state: settled });
  if (built.kind === 'error') return { ok: false, status: built.status, error: built.error };
  if (built.kind === 'failed') return { ok: false, status: 409, error: built.failure.error };
  return { ok: true, departments: built.plan.departments };
}
