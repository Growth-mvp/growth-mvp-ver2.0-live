import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { confirmedDepartmentKeysOf } from '@/lib/cascade/stage3DepartmentScope';
import { planConfirm } from '@/lib/cascade/stage3Confirm';
import { judgmentItemsOf, mergeConfirmedJudgments } from '@/lib/cascade/stage3ConfirmedJudgments';
import { AutoPilotPlanSchema, CANDIDATE_PROJECT_ID, latestDraft } from '@/lib/cascade/stage3StrategyBook';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace } from '@/lib/server/stage3StrategyBook';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { canRunAutoPilot } from '@/lib/autopilot/permission';

const input = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  draftId: AutoPilotPlanSchema.shape.draftId,
  candidateIds: z.array(z.string().regex(CANDIDATE_PROJECT_ID)).min(1).max(30),
});

const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED !== 'true') return error('AutoPilotは利用できません。', 404);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error('採用する計画を確認できませんでした。', 400);
  const { candidateIds, draftId, ...scope } = parsed.data;
  const admin = getSupabaseAdmin();
  const result = await loadStrategyAccess(admin, req, scope);
  if (!result.ok) return error('戦略を読み込めませんでした。', result.status);
  const { access } = result;
  if (!canRunAutoPilot(access.role)) return error('AutoPilotの採用は、会社の管理者（admin）だけが行えます。', 403);

  const loaded = await loadWorkspace(admin, scope.strategyId);
  if (!loaded.ok) return error('部門戦略案を読み込めませんでした。', loaded.status);
  const { state, version } = loaded.workspace;
  const draft = latestDraft(state);
  const stale = () => error('計画案が更新されました。画面を再読み込みしてください。', 409);
  if (!draft || draft.draftId !== draftId) return stale();

  if (draft.autoPilotHandoffId) {
    const { data } = await admin.from('strategy_data').select('stage2_final_document_edits')
      .eq('company_id', scope.companyId).eq('id', scope.strategyId).eq('revision', access.revision).maybeSingle();
    if (data?.stage2_final_document_edits?.autoPilot?.handoff?.id !== draft.autoPilotHandoffId) return stale();
  }

  const ids = new Set(candidateIds);
  const candidates = draft.newProjects.filter((candidate) => ids.has(candidate.candidateId));
  if (candidates.length !== ids.size) return stale();
  const plans: z.infer<typeof AutoPilotPlanSchema>[] = [];
  const selectionsByCandidate = new Map(state.projectSelections.map((item) => [item.candidateId, item] as const));
  for (const candidate of candidates) {
    const selection = selectionsByCandidate.get(candidate.candidateId);
    const plan = state.autoPilotPlans?.find((item) => item.draftId === draftId &&
      item.candidateId === candidate.candidateId && item.candidateSignature === JSON.stringify(candidate.project));
    if (!selection || !['pending', 'applied'].includes(selection.decision) || !plan || plan.bundle.ok !== true) return stale();
    plans.push(plan);
  }
  // Atomic adoption already committed all candidates. A resumed run must continue at STAGE4,
  // not attempt to insert the same projects and plan documents a second time.
  if (candidates.every((candidate) => selectionsByCandidate.get(candidate.candidateId)?.decision === 'applied')) {
    return NextResponse.json({ count: candidates.length, confirmedDepartments: new Set(candidates.map((candidate) => candidate.departmentKey)).size });
  }
  if (candidates.some((candidate) => selectionsByCandidate.get(candidate.candidateId)?.decision !== 'pending')) return stale();

  const departmentKeys = new Set(candidates.map((candidate) => candidate.departmentKey));
  const finalSelections = state.selections.map((selection) =>
    departmentKeys.has(selection.departmentKey) && selection.decision === 'pending'
      ? { ...selection, decision: 'applied' as const }
      : selection);
  const changes = finalSelections
    .filter((selection) => departmentKeys.has(selection.departmentKey) && selection.decision === 'applied')
    .map(({ departmentKey, departmentName, item, proposed, base }) => ({ departmentKey, departmentName, item, proposed, base }));

  const now = new Date().toISOString();
  const confirmed = planConfirm({
    departments: access.departments,
    changes,
    adoptions: candidates.map((candidate, index) => ({
      ...candidate, departmentName: plans[index].departmentName,
    })),
    mintId: () => crypto.randomUUID(),
    nowIso: now,
    actorUserId: access.userId,
  });
  if (!confirmed.ok || confirmed.adoptedProjectIds.length !== candidates.length) {
    return error('部門戦略案の整合を確認できませんでした。画面を再読み込みして再開してください。', 409);
  }
  const projectSelections = state.projectSelections.map((item) =>
    ids.has(item.candidateId) ? { ...item, decision: 'applied' as const } : item);
  const confirmedJudgments = mergeConfirmedJudgments({
    previous: state.confirmedJudgments ?? [],
    items: judgmentItemsOf({ projectSelections: projectSelections.filter((item) => ids.has(item.candidateId)), projectProposals: [] }),
    draftVersion: draft.version,
    confirmedAt: now,
  });
  const confirmedDepartmentKeys = [...new Set([...confirmedDepartmentKeysOf(state, access.departments), ...departmentKeys])];
  const { error: saveError } = await admin.rpc('autopilot_adopt_plans', {
    p_company_id: scope.companyId,
    p_strategy_id: scope.strategyId,
    p_actor_user_id: access.userId,
    p_expected_revision: access.revision,
    p_expected_version: version,
    p_departments: confirmed.departments,
    p_state: {
      ...state,
      status: 'confirmed',
      selections: finalSelections,
      projectSelections,
      confirmedDepartmentKeys,
      confirmed: {
        confirmedAt: now,
        appliedCount: changes.length + candidates.length,
        scopeDepartmentKeys: [...departmentKeys],
      },
      confirmedJudgments,
    },
    p_plans: plans.map((plan, index) => {
      const projectId = confirmed.adoptedProjectIds[index];
      const context = plan.bundle.context as { scope: Record<string, unknown> };
      return {
        projectId,
        bundle: { ...plan.bundle, context: { ...context, scope: { ...context.scope, projectId } } },
      };
    }),
  });
  if (saveError) {
    console.error('[autopilot-adopt] DB write failed', { code: saveError.code, message: saveError.message });
    if (/invalid_state/u.test(saveError.message)) {
      return error('部門戦略書の状態を確認できませんでした。画面を再読み込みしてください。', 409);
    }
    const conflict = /revision_changed|version_conflict|duplicate key/u.test(saveError.message);
    return conflict ? stale() : error('採用を保存できませんでした。実行計画とプロジェクトの登録を確認してください。', 503);
  }
  return NextResponse.json({ count: plans.length, confirmedDepartments: departmentKeys.size });
}
