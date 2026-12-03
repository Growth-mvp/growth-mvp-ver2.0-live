import 'server-only';

/* STAGE5：KPI実績の登録を、承認の前にサーバーで確かめる（担当者・開始・中止は、画面と同じ判定）。
 * 施策の担当者・中止は戦略データ（保存されたもの）から、開始は実行計画の記録から読む。 */
import { assigneeOf, krActualDenial, stopYmOf, type KrDenial } from './krActualPolicy';

type Query = {
  select(columns: string): Query;
  eq(column: string, value: unknown): Query;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
};

export type KrAuthorizeResult = { ok: true } | { ok: false; reason: KrDenial | 'project-missing' | 'plan-unavailable' };

function findProject(departments: unknown, projectId: string): Record<string, unknown> | null {
  const hits: Record<string, unknown>[] = [];
  for (const dept of Array.isArray(departments) ? departments : []) {
    const projects = (dept as { projects?: unknown })?.projects;
    for (const p of Array.isArray(projects) ? projects : []) {
      if (String((p as { id?: unknown })?.id ?? '') === projectId) hits.push(p as Record<string, unknown>);
    }
  }
  return hits.length === 1 ? hits[0] : null;
}

export async function authorizeKrActual(
  admin: { from(table: string): unknown },
  args: { userId: string; role: string | null; companyId: string; strategyId: string; projectId: string; asOfYm: string },
): Promise<KrAuthorizeResult> {
  const strategy = await (admin.from('strategy_data') as Query)
    .select('departments')
    .eq('id', args.strategyId)
    .eq('company_id', args.companyId)
    .maybeSingle();
  if (strategy.error) return { ok: false, reason: 'plan-unavailable' };
  const departments = (strategy.data as { departments?: unknown } | null)?.departments;
  const project = findProject(departments, args.projectId);
  if (!project) return { ok: false, reason: 'project-missing' };

  const plan = await (admin.from('stage4_plan_documents') as Query)
    .select('start_info')
    .eq('company_id', args.companyId)
    .eq('strategy_id', args.strategyId)
    .eq('project_id', args.projectId)
    .maybeSingle();
  if (plan.error) return { ok: false, reason: 'plan-unavailable' };
  const startInfo = (plan.data as { start_info?: unknown } | null)?.start_info;

  const denial = krActualDenial(
    { userId: args.userId, role: args.role },
    { assigneeUserId: assigneeOf(project), started: startInfo != null, stopYm: stopYmOf(project) },
    args.asOfYm,
  );
  return denial ? { ok: false, reason: denial } : { ok: true };
}
