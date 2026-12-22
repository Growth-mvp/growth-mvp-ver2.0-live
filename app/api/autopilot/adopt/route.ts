import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { planConfirm } from '@/lib/cascade/stage3Confirm';
import { judgmentItemsOf, mergeConfirmedJudgments } from '@/lib/cascade/stage3ConfirmedJudgments';
import { AutoPilotPlanSchema, CANDIDATE_PROJECT_ID, latestDraft } from '@/lib/cascade/stage3StrategyBook';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace } from '@/lib/server/stage3StrategyBook';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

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
  if (access.role !== 'admin' && access.role !== 'manager') return error('編集権限が必要です。', 403);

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
  const plans = [];
  for (const candidate of candidates) {
    const selection = state.projectSelections.find((item) => item.candidateId === candidate.candidateId);
    const plan = state.autoPilotPlans?.find((item) => item.draftId === draftId &&
      item.candidateId === candidate.candidateId && item.candidateSignature === JSON.stringify(candidate.project));
    if (!selection || selection.decision !== 'pending' || !plan || plan.bundle.ok !== true) return stale();
    plans.push(plan);
  }

  const now = new Date().toISOString();
  const confirmed = planConfirm({
    departments: access.departments,
    changes: [],
    adoptions: candidates.map((candidate, index) => ({
      ...candidate, departmentName: plans[index].departmentName,
    })),
    mintId: () => crypto.randomUUID(),
    nowIso: now,
    actorUserId: access.userId,
  });
  if (!confirmed.ok || confirmed.adoptedProjectIds.length !== candidates.length) {
    return error('既存のプロジェクトを確認してください。', 409);
  }
  const projectSelections = state.projectSelections.map((item) =>
    ids.has(item.candidateId) ? { ...item, decision: 'applied' as const } : item);
  const confirmedJudgments = mergeConfirmedJudgments({
    previous: state.confirmedJudgments ?? [],
    items: judgmentItemsOf({ projectSelections: projectSelections.filter((item) => ids.has(item.candidateId)), projectProposals: [] }),
    draftVersion: draft.version,
    confirmedAt: now,
  });
  const { error: saveError } = await admin.rpc('autopilot_adopt_plans', {
    p_company_id: scope.companyId,
    p_strategy_id: scope.strategyId,
    p_actor_user_id: access.userId,
    p_expected_revision: access.revision,
    p_expected_version: version,
    p_departments: confirmed.departments,
    p_state: {
      ...state,
      projectSelections,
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
  return NextResponse.json({ count: plans.length });
}
