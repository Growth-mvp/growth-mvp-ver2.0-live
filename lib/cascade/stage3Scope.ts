import { countDepartments, departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { adjustmentPlanUnits } from '@/lib/cascade/projectLifecycle';
import { planConfirm } from '@/lib/cascade/stage3Confirm';
import { planInputsOf } from '@/lib/cascade/stage3PlannedDepartments';
import { settleLegacySelections } from '@/lib/cascade/stage3Settle';
import type { WorkspaceState } from '@/lib/cascade/stage3StrategyBook';

type AnyRecord = Record<string, unknown>;

export type DepartmentWorkGap = { departmentKey: string; name: string; reason: 'strategy' | 'projects' };

/** 部門間調整の対象になる事業・部門数（確定後に行動計画が残る部門の数）。分析・検証・確定はこの数で判定する。計算できなければ null */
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

/** 戦略書の作成やプロジェクトの採否がまだ残っている事業・部門。残っている間は「部門間調整は不要」と判定しない */
export function departmentWorkGapsOf(departments: unknown[], state: WorkspaceState): DepartmentWorkGap[] {
  return (departments as AnyRecord[]).flatMap((dept): DepartmentWorkGap[] => {
    const departmentKey = departmentKeyOf(dept);
    const name = String(dept.name ?? '');
    const hasStrategy = state.drafts.some((d) => d.kind === 'initial' && (d.generatedDepartmentKeys ?? []).includes(departmentKey));
    if (!hasStrategy) return [{ departmentKey, name, reason: 'strategy' as const }];
    const hasOpenProject = state.projectSelections.some((p) => p.departmentKey === departmentKey && p.decision === 'pending');
    return hasOpenProject ? [{ departmentKey, name, reason: 'projects' as const }] : [];
  });
}

export function departmentWorkBlockerOf(gaps: DepartmentWorkGap[]): string | null {
  if (gaps.length === 0) return null;
  const items = gaps.map((g) => `${g.name}（${g.reason === 'strategy' ? '戦略書の作成' : 'プロジェクトの採否'}）`);
  return `まだ作業が残っている事業・部門があります：${items.join('、')}。作業を終えると、部門間調整が必要かを判定して確定できます。`;
}
