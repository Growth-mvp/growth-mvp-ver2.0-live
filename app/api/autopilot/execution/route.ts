import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AutoPilotPlanSchema, CANDIDATE_PROJECT_ID, latestDraft } from '@/lib/cascade/stage3StrategyBook';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { canRunAutoPilot } from '@/lib/autopilot/permission';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace, saveWorkspace } from '@/lib/server/stage3StrategyBook';
import { logAuditEvent } from '@/lib/server/auditLog';
import { generateWorkingPlan } from '@/lib/stage4/plan/planGenerate';
import { stage4Generation } from '@/lib/stage4/plan/serverWiring';
import { isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import { currentMonthInJapan } from '@/lib/autopilot/snapshot';
import { withDepartmentOwnerFallback } from '@/lib/autopilot/ownerCandidate';
import type { Department, Project } from '@/types/strategy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const input = z.object({
  companyId: z.string().uuid(), strategyId: z.string().uuid(),
  draftId: AutoPilotPlanSchema.shape.draftId, candidateId: z.string().regex(CANDIDATE_PROJECT_ID),
});
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED !== 'true') return json({ error: 'AutoPilotは利用できません。' }, 404);
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: '対象の下書きを確認できませんでした。' }, 400);
  const key = parsed.data;
  try {
    const admin = getSupabaseAdmin();
    const accessed = await loadStrategyAccess(admin, req, key);
    if (!accessed.ok) return json({ error: '対象の戦略を読み込めませんでした。' }, accessed.status);
    const access = accessed.access;
    if (!canRunAutoPilot(access.role)) return json({ error: 'AutoPilotの実行は、会社の管理者（admin）だけが行えます。' }, 403);

    const loaded = await loadWorkspace(admin, key.strategyId);
    if (!loaded.ok) return json({ error: '部門戦略の作業版を確認できませんでした。' }, loaded.status);
    const { workspace } = loaded;
    const draft = latestDraft(workspace.state);
    const conflict = (code: string, error: string) => {
      console.warn('[autopilot-execution] candidate conflict', {
        code, requestedDraftId: key.draftId, currentDraftId: draft?.draftId,
        candidateId: key.candidateId, workspaceVersion: workspace.version,
      });
      return json({ code, error }, 409);
    };
    if (!draft || draft.draftId !== key.draftId) {
      return conflict('draft_changed', '部門戦略の作業版が変わりました。再読み込みしてから再開してください。');
    }
    const candidate = draft.newProjects.find((entry) => entry.candidateId === key.candidateId);
    if (!candidate) return conflict('candidate_missing', '対象の施策案が部門戦略の作業版にありません。');
    const department = (access.departments as unknown as Department[]).find((dept) =>
      departmentKeyOf(dept as unknown as Record<string, unknown>) === candidate?.departmentKey);
    const selection = workspace.state.projectSelections.find(({ candidateId }) => candidateId === key.candidateId);
    if (!department) return conflict('department_missing', '施策案に紐づく事業・部門が見つかりません。');
    if (!selection) return conflict('selection_missing', '対象の施策案の採否記録が見つかりません。');
    if (selection.decision === 'applied') {
      const linkedProjects = (department.projects ?? []).filter((project) =>
        project.sourceCandidateId === candidate.candidateId && isProjectActive(project));
      const projectId = linkedProjects.length === 1 ? linkedProjects[0].id : undefined;
      if (projectId === undefined || projectId === null || !String(projectId).trim()) {
        return conflict('applied_project_unresolved', '確定済み施策に紐づく正式プロジェクトを特定できませんでした。');
      }
      return json({ existingProjectId: String(projectId) });
    }
    if (selection.decision !== 'pending') {
      return conflict('candidate_not_pending', '対象の施策案は保留、または不採用になっています。');
    }
    const candidateSignature = JSON.stringify(candidate.project);
    const savedPlan = workspace.state.autoPilotPlans?.find((item) =>
      item.draftId === key.draftId && item.candidateId === key.candidateId && item.candidateSignature === candidateSignature);

    const { data: row, error } = await admin.from('strategy_data').select('*')
      .eq('company_id', key.companyId).eq('id', key.strategyId).eq('revision', access.revision).maybeSingle();
    if (error || !row) return json({ error: '保存済みの戦略データが更新されました。' }, 409);
    const strategy = stage4Generation.mapStrategy(row);
    const handoff = strategy.stage2FinalDocumentEdits?.autoPilot?.handoff;
    if (draft.autoPilotHandoffId && handoff?.id !== draft.autoPilotHandoffId) {
      return json({ error: '全社戦略案が更新されました。部門戦略案から再開してください。' }, 409);
    }
    if (savedPlan) return json({ plan: savedPlan });
    const finalStory = draft.autoPilotHandoffId
      ? row.final_story_draft
      : [row.final_story_final, row.final_story_edited, row.final_story_draft].find(isValidFinalStoryDraft);
    if (!isValidFinalStoryDraft(finalStory)) return json({ error: 'STAGE2の最終戦略案が保存されていません。' }, 409);

    const departmentRole = workspace.state.selections.find((selection) =>
      selection.departmentKey === candidate.departmentKey && selection.item === 'mission' && selection.decision === 'pending');
    const project = withDepartmentOwnerFallback(
      { ...candidate.project, id: key.candidateId } as unknown as Project, department.name,
    );
    const outcome = await generateWorkingPlan({
      membershipCompanyId: key.companyId, requestedStrategyId: key.strategyId,
      requestedProjectId: key.candidateId, currentYm: currentMonthInJapan(),
      strategy: {
        ...strategy, finalStory,
        stage3_strategy_bridge: draft.autoPilotHandoffId ? handoff?.bridge : strategy.stage3_strategy_bridge,
        departments: (strategy.departments ?? []).map((entry) =>
          departmentKeyOf(entry as unknown as Record<string, unknown>) === candidate.departmentKey
            ? { ...entry, id: entry.id ?? candidate.departmentKey, mission: typeof departmentRole?.proposed.mission === 'string' ? departmentRole.proposed.mission : entry.mission, projects: [...(entry.projects ?? []), project] }
            : entry),
      },
    }, { companyName: strategy.companyName ?? '', departmentName: department.name }, stage4Generation);
    if (!outcome.ok) return json({ error: outcome.message }, 422);
    req.signal.throwIfAborted();

    const latest = await loadStrategyAccess(admin, req, key);
    if (!latest.ok || latest.access.revision !== access.revision) {
      return json({ error: '生成中に戦略が更新されたため、最新の内容で再開してください。' }, 409);
    }
    const plan = AutoPilotPlanSchema.parse({
      draftId: key.draftId, candidateId: key.candidateId, candidateSignature,
      departmentName: department.name, projectTitle: project.title, bundle: outcome.bundle,
    });
    const next = [...(workspace.state.autoPilotPlans ?? []).filter((item) =>
      item.draftId === key.draftId && item.candidateId !== key.candidateId), plan];
    const saved = await saveWorkspace(admin, {
      ...key, userId: access.userId, expectedVersion: workspace.version, state: { ...workspace.state, autoPilotPlans: next },
    });
    if (!saved.ok) return json({ error: '作業版を保存できませんでした。最新の内容で再開してください。' }, saved.status);
    await logAuditEvent({
      actorUserId: access.userId, companyId: key.companyId, action: 'AUTOPILOT_PLAN_DRAFT_SAVED',
      targetType: 'strategy', targetId: key.strategyId, metadata: { candidateId: key.candidateId },
    });
    return json({ plan });
  } catch {
    return json({ error: '実行計画案を作成できませんでした。' }, 502);
  }
}
