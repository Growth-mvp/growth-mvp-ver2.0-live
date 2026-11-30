import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import type { WorkspaceState } from '@/lib/cascade/stage3StrategyBook';

type AnyRecord = Record<string, unknown>;

/** 戦略書の作成や変更の記録がある部門の鍵（草案・選択・プロジェクトのどれかに残っていれば、作業がある） */
export function departmentsWithWorkOf(state: WorkspaceState): Set<string> {
  const keys = new Set<string>();
  for (const d of state.drafts) {
    for (const key of d.generatedDepartmentKeys ?? []) keys.add(key);
    for (const dept of (d.departments ?? []) as AnyRecord[]) keys.add(departmentKeyOf(dept));
  }
  for (const s of state.selections) keys.add(s.departmentKey);
  for (const p of state.projectSelections) keys.add(p.departmentKey);
  for (const e of state.projectEdits) keys.add(e.departmentKey);
  for (const r of state.projectRemovals) keys.add(r.departmentKey);
  for (const p of state.projectProposals) keys.add(p.departmentKey);
  return keys;
}

/** 今回の確定対象の事業・部門の鍵。未指定なら、作業がある登録済みの部門（未作成の部門は既定では対象外） */
export function scopeKeySetOf(state: WorkspaceState, departments: unknown[]): Set<string> {
  const registered = (departments as AnyRecord[]).map((d) => departmentKeyOf(d));
  if (!state.scopeDepartmentKeys) {
    const work = departmentsWithWorkOf(state);
    return new Set(registered.filter((key) => work.has(key)));
  }
  const wanted = new Set(state.scopeDepartmentKeys);
  return new Set(registered.filter((key) => wanted.has(key)));
}

/** 対象外の事業・部門は、正式データの値をそのまま残す（確定の計画で変わらないようにする） */
export function keepOutOfScopeDepartments(planned: unknown[], official: unknown[], scope: Set<string>): unknown[] {
  const officialByKey = new Map((official as AnyRecord[]).map((d) => [departmentKeyOf(d), d] as const));
  return (planned as AnyRecord[]).map((d) => {
    const key = departmentKeyOf(d);
    return scope.has(key) ? d : (officialByKey.get(key) ?? d);
  });
}
