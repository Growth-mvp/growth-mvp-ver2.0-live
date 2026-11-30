import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { planConfirm } from '@/lib/cascade/stage3Confirm';
import { settleLegacySelections } from '@/lib/cascade/stage3Settle';
import { scopeKeySetOf } from '@/lib/cascade/stage3DepartmentScope';
import type { NewProjectCandidate, WorkspaceState } from '@/lib/cascade/stage3StrategyBook';

type AnyRecord = Record<string, unknown>;
type PlanArgs = Parameters<typeof planConfirm>[0];
export type PlanInputs = Required<Pick<PlanArgs, 'changes' | 'adoptions' | 'projectEdits' | 'projectRemovals'>>;

function departmentNameOf(departments: unknown, key: string): string {
  const list = Array.isArray(departments) ? departments : [];
  const hit = list.find((d) => d && typeof d === 'object' && departmentKeyOf(d as AnyRecord) === key) as AnyRecord | undefined;
  return typeof hit?.name === 'string' ? hit.name : key;
}

function linkedProjectOf(departments: unknown, departmentKey: string, candidateId: string): AnyRecord | undefined {
  const dept = (Array.isArray(departments) ? departments : []).find(
    (d) => d && typeof d === 'object' && departmentKeyOf(d as AnyRecord) === departmentKey,
  ) as AnyRecord | undefined;
  const list = Array.isArray(dept?.projects) ? (dept.projects as AnyRecord[]) : [];
  return list.find((p) => p && typeof p === 'object' && p.sourceCandidateId === candidateId);
}

function findCandidate(state: WorkspaceState, candidateId: string): NewProjectCandidate | undefined {
  for (let i = state.drafts.length - 1; i >= 0; i -= 1) {
    const hit = state.drafts[i].newProjects.find((np) => np.candidateId === candidateId);
    if (hit) return hit;
  }
  return undefined;
}

const sameList = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 作業版の内容を、保存済みの正式データに当てるための入力にする（DBは使わない）。
 * 確定と、分析・再検証の基準になる計画で、同じ入力を使う。
 */
export function planInputsOf(
  state: WorkspaceState,
  departments: unknown[],
): { ok: true; inputs: PlanInputs } | { ok: false; error: 'candidate_missing' } {
  const scope = scopeKeySetOf(state, departments);
  const changes = state.selections
    .filter((s) => s.decision === 'applied' && scope.has(s.departmentKey))
    .map((s) => ({
      departmentKey: s.departmentKey,
      departmentName: s.departmentName,
      item: s.item,
      proposed: s.proposed,
      base: s.base,
    }));

  const adoptions: PlanInputs['adoptions'] = [];
  for (const ps of state.projectSelections.filter((p) => p.decision === 'applied' && scope.has(p.departmentKey))) {
    const candidate = findCandidate(state, ps.candidateId);
    if (!candidate) return { ok: false, error: 'candidate_missing' };
    adoptions.push({
      departmentKey: ps.departmentKey,
      departmentName: ps.departmentName,
      candidateId: ps.candidateId,
      project: candidate.project,
    });
  }

  const manualEdits: PlanInputs['projectEdits'] = state.projectEdits.filter((e) => scope.has(e.departmentKey)).map((e) => ({
    departmentKey: e.departmentKey,
    departmentName: departmentNameOf(departments, e.departmentKey),
    projectId: e.projectId,
    fields: e.fields,
    base: e.base,
  }));
  const proposalEdits: PlanInputs['projectEdits'] = state.projectProposals
    .filter((p) => p.decision === 'adopted' && scope.has(p.departmentKey))
    .map((p) => ({
      departmentKey: p.departmentKey,
      departmentName: p.departmentName,
      projectId: p.projectId,
      fields: { title: p.proposed.title, reason: p.proposed.reason, hypothesis: p.proposed.hypothesis, description: p.proposed.description },
      base: { title: p.base.title, reason: p.base.reason, hypothesis: p.base.hypothesis, description: p.base.description },
      kpis: sameList(p.base.kpis, p.proposed.kpis) ? undefined : { base: p.base.kpis, next: p.proposed.kpis },
    }));
  const projectEdits = [...manualEdits, ...proposalEdits];

  const removalFromRecord: PlanInputs['projectRemovals'] = state.projectRemovals.filter((r) => scope.has(r.departmentKey)).map((r) => ({
    departmentKey: r.departmentKey,
    departmentName: departmentNameOf(departments, r.departmentKey),
    projectId: r.projectId,
    base: r.base,
  }));
  const discardedExclusions: PlanInputs['projectRemovals'] = [];
  for (const ps of state.projectSelections.filter((p) => p.decision === 'discarded' && scope.has(p.departmentKey))) {
    const linked = linkedProjectOf(departments, ps.departmentKey, ps.candidateId);
    if (!linked || !isProjectActive(linked)) continue;
    discardedExclusions.push({
      departmentKey: ps.departmentKey,
      departmentName: ps.departmentName,
      projectId: String(linked.id),
      base: { title: String(linked.title ?? '') },
    });
  }
  const projectRemovals = [...removalFromRecord, ...discardedExclusions];

  // 計画から外す・不採用にする施策の文章変更は反映しない（外す判断が優先する）
  const removedRefs = new Set(projectRemovals.map((r) => `${r.departmentKey} ${r.projectId}`));
  const keptEdits = projectEdits.filter((e) => !removedRefs.has(`${e.departmentKey} ${e.projectId}`));

  return { ok: true, inputs: { changes, adoptions, projectEdits: keptEdits, projectRemovals } };
}

/**
 * 確定前の計画の部門データ（DBは使わない）。保存時の検証で、採用済みの新規プロジェクトを含めて参照を照合するために使う。
 * 計画が作れない（基準の値が変わった等）ときは ok: false。その場合は正式データだけで照合する。
 */
export function previewPlannedDepartments(
  state: WorkspaceState,
  departments: unknown[],
): { ok: true; departments: unknown[] } | { ok: false } {
  const settled = settleLegacySelections(state, departments).state;
  const pre = planInputsOf(settled, departments);
  if (!pre.ok) return { ok: false };
  let spare = 0;
  const plan = planConfirm({
    departments,
    ...pre.inputs,
    referencedProjectKeys: new Set(),
    mintId: () => `p-preview-${(spare += 1)}`,
    nowIso: '',
    actorUserId: null,
  });
  if (!plan.ok) return { ok: false };
  return { ok: true, departments: plan.departments };
}
