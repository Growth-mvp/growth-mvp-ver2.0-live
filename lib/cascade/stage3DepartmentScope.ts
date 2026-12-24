import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { confirmedJudgmentOf } from '@/lib/cascade/stage3ConfirmedJudgments';
import type { WorkspaceState } from '@/lib/cascade/stage3StrategyBook';

type AnyRecord = Record<string, unknown>;

/* 戦略書を実際に生成した部門の鍵。新しい草案は generatedDepartmentKeys に生成した部門を記録する。
 * その記録が無い旧い草案は、従来どおり草案の部門の一覧で生成済みと読む（旧データとの互換） */
export function generatedDepartmentsOf(state: WorkspaceState): Set<string> {
  const keys = new Set<string>();
  for (const d of state.drafts) {
    if (d.generatedDepartmentKeys) {
      for (const key of d.generatedDepartmentKeys) keys.add(key);
    } else {
      for (const dept of (d.departments ?? []) as AnyRecord[]) keys.add(departmentKeyOf(dept));
    }
  }
  return keys;
}

/** 戦略書の生成・変更の記録がある部門の鍵（生成した草案・変更案・プロジェクトの記録のどれかが残っていれば、作業がある） */
export function departmentsWithWorkOf(state: WorkspaceState): Set<string> {
  const keys = generatedDepartmentsOf(state);
  // 利用者が採否を付けた調整案に関係する部門は、その調整の作業の対象（変更の記録がまだ無くても作業がある）
  for (const c of state.analysis?.candidates ?? []) {
    if (state.candidateDecisions[c.id]) for (const d of c.departments) keys.add(d.departmentKey);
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

/** これまでに確定済みの事業・部門の鍵（累積）。確定の記録が無い旧データは、全社の確定として登録部門全体を確定済みとする */
export function confirmedDepartmentKeysOf(state: WorkspaceState, departments: unknown[]): Set<string> {
  const registered = (departments as AnyRecord[]).map((d) => departmentKeyOf(d));
  if (state.confirmedDepartmentKeys) {
    const kept = new Set(state.confirmedDepartmentKeys);
    return new Set(registered.filter((key) => kept.has(key)));
  }
  if (!state.confirmed) return new Set();
  const scoped = state.confirmed.scopeDepartmentKeys;
  if (!scoped) return new Set(registered);
  const kept = new Set(scoped);
  return new Set(registered.filter((key) => kept.has(key)));
}

/** The adopted AutoPilot candidate identifies the document to render after a partial rerun. */
export function adoptedAutoPilotDraftOf(
  state: WorkspaceState,
  departmentKey: string,
  linkedCandidateIds: ReadonlySet<string>,
  confirmedInScope: boolean,
) {
  return [...state.drafts].reverse().find((draft) => draft.source === 'autopilot' &&
    draft.newProjects.some(({ departmentKey: key, candidateId }) => {
      if (key !== departmentKey || !linkedCandidateIds.has(candidateId)) return false;
      const judgment = confirmedJudgmentOf(state.confirmedJudgments, 'project', key, candidateId);
      if (judgment?.decision === 'adopted') return true;
      return confirmedInScope && state.projectSelections.some((item) =>
        item.departmentKey === key && item.candidateId === candidateId && item.decision === 'applied');
    }));
}

/** 対象外の事業・部門は、正式データの値をそのまま残す（確定の計画で変わらないようにする） */
export function keepOutOfScopeDepartments(planned: unknown[], official: unknown[], scope: Set<string>): unknown[] {
  const officialByKey = new Map((official as AnyRecord[]).map((d) => [departmentKeyOf(d), d] as const));
  return (planned as AnyRecord[]).map((d) => {
    const key = departmentKeyOf(d);
    return scope.has(key) ? d : (officialByKey.get(key) ?? d);
  });
}

/** 候補が今回の対象の部門に関係するか（関係する部門が1つでも対象にあれば、その候補の判断は今回の作業）。 */
export function touchesScope(departments: ReadonlyArray<{ departmentKey: string }>, scope: ReadonlySet<string>): boolean {
  return departments.some((d) => scope.has(d.departmentKey));
}

/** 候補のうち、今回の対象の外にある部門の名前。採用すると対象外の部門の正式データも変わるため、空でなければ採用できない。 */
export function outsideScopeNamesOf(
  departments: ReadonlyArray<{ departmentKey: string; name?: string }>,
  scope: ReadonlySet<string>,
): string[] {
  return departments.filter((d) => !scope.has(d.departmentKey)).map((d) => d.name ?? d.departmentKey);
}
