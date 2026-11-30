import { countDepartments, departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { adjustmentPlanUnits } from '@/lib/cascade/projectLifecycle';
import { planConfirm } from '@/lib/cascade/stage3Confirm';
import { planInputsOf } from '@/lib/cascade/stage3PlannedDepartments';
import { departmentsWithWorkOf, outsideScopeNamesOf, scopeKeySetOf, touchesScope } from '@/lib/cascade/stage3DepartmentScope';
import { settleLegacySelections } from '@/lib/cascade/stage3Settle';
import type { WorkspaceState } from '@/lib/cascade/stage3StrategyBook';

type AnyRecord = Record<string, unknown>;

export type DepartmentWorkGap = { departmentKey: string; name: string; reason: 'strategy' | 'projects' };

/** 部門間調整の対象になる事業・部門数（今回の対象の変更を当てた計画で、行動計画が残る部門の数）。計算できなければ null */
export function adjustmentDepartmentCountOf(departments: unknown[], state: WorkspaceState): number | null {
  const settled = settleLegacySelections(state, departments).state;
  const pre = planInputsOf(settled, departments);
  if (!pre.ok) return null;
  const { changes, adoptions, projectEdits, projectRemovals } = pre.inputs;
  const plan = planConfirm({
    departments,
    changes,
    adoptions,
    projectEdits,
    projectRemovals,
    referencedProjectKeys: new Set(),
    mintId: () => 'scope',
    nowIso: '',
    actorUserId: null,
  });
  if (!plan.ok) return null;
  return countDepartments(adjustmentPlanUnits(plan.departments));
}

/** 今回の対象の事業・部門で、戦略策定や採否がまだ残っているもの。対象外の部門は含めない */
export function departmentWorkGapsOf(departments: unknown[], state: WorkspaceState): DepartmentWorkGap[] {
  const scope = scopeKeySetOf(state, departments);
  const work = departmentsWithWorkOf(state);
  return (departments as AnyRecord[])
    .filter((dept) => scope.has(departmentKeyOf(dept)))
    .flatMap((dept): DepartmentWorkGap[] => {
      const departmentKey = departmentKeyOf(dept);
      const name = String(dept.name ?? '');
      const hasStrategy = work.has(departmentKey);
      if (!hasStrategy) return [{ departmentKey, name, reason: 'strategy' as const }];
      const hasOpenProject = state.projectSelections.some((p) => p.departmentKey === departmentKey && p.decision === 'pending');
      return hasOpenProject ? [{ departmentKey, name, reason: 'projects' as const }] : [];
    });
}

/** 今回の対象なのに戦略書がまだ無い部門。対象に入れた以上、外すか作るかを選んでもらう（確定はこれを必ず止める） */
export function unwrittenStrategyBlockerOf(gaps: DepartmentWorkGap[]): string | null {
  const missing = gaps.filter((g) => g.reason === 'strategy');
  if (missing.length === 0) return null;
  return `今回の確定対象の「${missing.map((g) => g.name).join('・')}」は戦略書が未作成です。戦略書を作るか、確定の対象から外してください。`;
}

export function scopeEmptyBlockerOf(departments: unknown[], state: WorkspaceState): string | null {
  return scopeKeySetOf(state, departments).size === 0 ? '今回の確定対象の事業・部門を1つ以上選んでください。' : null;
}

/** 採否がまだ残っている対象の部門。調整が必要かを判定する前に、残りの作業を案内する */
export function departmentWorkBlockerOf(gaps: DepartmentWorkGap[]): string | null {
  const open = gaps.filter((g) => g.reason === 'projects');
  if (open.length === 0) return null;
  const items = open.map((g) => `${g.name}（プロジェクトの採否）`);
  return `まだ作業が残っている事業・部門があります：${items.join('、')}。作業を終えると、部門間調整が必要かを判定して確定できます。`;
}

/** 採用した調整案が、今回の確定対象の外の事業・部門にも変更を求めるか。求める場合は、その部門を対象に含めてもらう（一部だけ反映して完了にしない） */
export function adoptedOutsideScopeBlockerOf(state: WorkspaceState, scope: ReadonlySet<string>): string | null {
  const hits = (state.analysis?.candidates ?? [])
    .filter((c) => state.candidateDecisions[c.id] === 'adopted')
    // 今回の対象にまったく関係しない調整案は、今回の確定を妨げない
    .filter((c) => touchesScope(c.departments, scope))
    .flatMap((c) => {
      const outside = outsideScopeNamesOf(c.departments, scope);
      return outside.length > 0 ? [`「${c.title}」（${outside.join('・')}）`] : [];
    });
  if (hits.length === 0) return null;
  return `採用した調整案が、今回の確定対象の外の事業・部門にも変更を求めています：${hits.join('、')}。対象に含めるか、その調整案を採用しないでください。`;
}
