// /app/api/stage3/strategy-book/confirm/route.ts
// STAGE3: 採用された変更案と新規プロジェクトを、正式データへ一括で反映して確定する。
// 検証はサーバーで行い、書き込みは stage3_confirm_strategy_book（DBの1トランザクション）で行う。
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';
import { failResponse } from '@/lib/server/stage3DepartmentWrite';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { confirmAtomically, loadWorkspace } from '@/lib/server/stage3StrategyBook';
import { latestDraft, planBasisKey, verifyWorkspaceState, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { judgmentItemsOf, mergeConfirmedJudgments } from '@/lib/cascade/stage3ConfirmedJudgments';
import { analysisBlockerOf, judgmentBlockerOf, judgmentSummaryOf, verificationBlockerOf } from '@/lib/cascade/stage3Judgments';
import { countDepartments } from '@/lib/cascade/stage3Adjustment';
import { adjustmentPlanUnits } from '@/lib/cascade/projectLifecycle';
import {
  adoptedOutsideScopeBlockerOf,
  departmentWorkBlockerOf,
  departmentWorkGapsOf,
  scopeEmptyBlockerOf,
  unwrittenStrategyBlockerOf,
} from '@/lib/cascade/stage3Scope';
import { confirmedDepartmentKeysOf, keepOutOfScopeDepartments, scopeKeySetOf } from '@/lib/cascade/stage3DepartmentScope';
import { buildConfirmPlan } from '@/lib/server/stage3ConfirmPlan';
import { settleLegacySelections } from '@/lib/cascade/stage3Settle';

const BodySchema = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  expectedVersion: z.number().int().min(1),
});

const CONFIRM_ROLES = ['admin', 'manager'];

export async function POST(req: Request) {
  try {
    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return failResponse(400, 'invalid_request');
    const body = parsed.data;

    const admin = getSupabaseAdmin();
    const access = await loadStrategyAccess(admin, req, body);
    if (!access.ok) return failResponse(access.status, access.error);
    const { access: who } = access;
    if (!CONFIRM_ROLES.includes(who.role)) return failResponse(403, 'insufficient_role');
    if (who.revision !== body.expectedRevision) return failResponse(409, 'revision_changed');

    const loaded = await loadWorkspace(admin, body.strategyId);
    if (!loaded.ok) return failResponse(loaded.status, loaded.error);
    if (loaded.workspace.version !== body.expectedVersion) return failResponse(409, 'version_conflict');

    const verified = verifyWorkspaceState(loaded.workspace.state, who.departments);
    if (!verified.ok) return failResponse(409, verified.error);
    if (verified.state.status === 'confirmed') return failResponse(409, 'already_confirmed');
    const current = settleLegacySelections(verified.state, who.departments).state;

    const built = await buildConfirmPlan(admin, {
      companyId: body.companyId,
      strategyId: body.strategyId,
      state: current,
      departments: who.departments,
      actorUserId: who.userId,
    });
    if (built.kind === 'error') return failResponse(built.status, built.error);
    if (built.kind === 'failed') {
      return NextResponse.json(
        { ok: false, error: built.failure.error, departmentName: built.failure.departmentName, item: built.failure.item },
        { status: 409 },
      );
    }
    const plan = built.plan;

    const scope = scopeKeySetOf(verified.state, who.departments);
    if (scopeEmptyBlockerOf(who.departments, verified.state)) return failResponse(409, 'scope_empty');
    const gaps = departmentWorkGapsOf(who.departments, verified.state);
    if (unwrittenStrategyBlockerOf(gaps)) return failResponse(409, 'scope_strategy_missing');
    // 対象外の部門にも変更が及ぶ採用は、一部だけ反映して完了にしない。対象内の未判断は確定を止める
    if (adoptedOutsideScopeBlockerOf(verified.state, scope)) return failResponse(409, 'scope_adjustment_outside');
    if (judgmentBlockerOf(judgmentSummaryOf(verified.state, scope)) !== null) return failResponse(409, 'judgment_undecided');
    const scopeCount = countDepartments(adjustmentPlanUnits(plan.departments));
    if (scopeCount < 2 && departmentWorkBlockerOf(gaps) !== null) {
      return failResponse(409, 'department_work_pending');
    }
    if (analysisBlockerOf(scopeCount, verified.state.analysis) !== null) {
      return failResponse(409, verified.state.analysis === null ? 'analysis_required' : 'analysis_outdated');
    }
    const verificationBlock = verificationBlockerOf({
      departmentCount: scopeCount,
      verification: verified.state.verification,
      basisKey: planBasisKey(verified.state),
      decisions: verified.state.verificationDecisions,
      scope,
    });
    if (verificationBlock) return failResponse(409, verificationBlock.code);

    const confirmedAt = new Date().toISOString();
    const confirmedState: WorkspaceState = {
      ...current,
      status: 'confirmed',
      // 確定時の判断は表示用に残す（正式データの確定には使わない）。作業用の採否は、次の確定で再処理されないよう保留に戻す
      confirmedJudgments: mergeConfirmedJudgments({
        previous: current.confirmedJudgments ?? [],
        // 対象外の判断は、今回の確定の記録に入れない
        items: judgmentItemsOf({
          projectSelections: current.projectSelections.filter((p) => scope.has(p.departmentKey)),
          projectProposals: current.projectProposals.filter((p) => scope.has(p.departmentKey)),
        }),
        draftVersion: latestDraft(current)?.version ?? null,
        confirmedAt,
      }),
      // 対象外の事業・部門の作業中の採否・編集・削除は、次に対象に入れるまで残す
      projectSelections: current.projectSelections.map((p) =>
        !scope.has(p.departmentKey) || p.decision === 'deferred' ? p : { ...p, decision: 'deferred' },
      ),
      projectEdits: current.projectEdits.filter((e) => !scope.has(e.departmentKey)),
      projectRemovals: current.projectRemovals.filter((r) => !scope.has(r.departmentKey)),
      projectProposals: current.projectProposals.filter((p) => !scope.has(p.departmentKey)),
      scopeDepartmentKeys: [...scope],
      confirmedDepartmentKeys: [...new Set([...confirmedDepartmentKeysOf(verified.state, who.departments), ...scope])],
      confirmed: { confirmedAt, appliedCount: plan.appliedCount, scopeDepartmentKeys: [...scope] },
    };
    // 対象外の事業・部門は、正式データの値をそのまま残す（書き込みの範囲は今回の対象だけ）
    const writtenDepartments = keepOutOfScopeDepartments(plan.departments, who.departments, scope);
    const finalCheck = verifyWorkspaceState(confirmedState, writtenDepartments);
    if (!finalCheck.ok) return failResponse(409, finalCheck.error);

    const saved = await confirmAtomically(admin, {
      companyId: body.companyId,
      strategyId: body.strategyId,
      actorUserId: who.userId,
      expectedRevision: body.expectedRevision,
      expectedVersion: body.expectedVersion,
      departments: writtenDepartments,
      state: confirmedState,
    });
    if (!saved.ok) return failResponse(saved.status, saved.error);

    await logAuditEvent({
      companyId: body.companyId,
      actorUserId: who.userId,
      action: 'stage3_strategy_book_confirmed',
      targetType: 'strategy',
      targetId: body.strategyId,
      metadata: {
        appliedCount: plan.appliedCount,
        editedProjectCount: plan.editedProjectCount,
        adoptedProjectIds: plan.adoptedProjectIds,
        excludedProjectIds: plan.excludedProjectIds,
        revision: saved.revision,
      },
    });

    return NextResponse.json({
      ok: true,
      revision: saved.revision,
      version: saved.version,
      appliedCount: plan.appliedCount,
      adoptedProjectIds: plan.adoptedProjectIds,
      excludedProjectIds: plan.excludedProjectIds,
      scopeDepartmentKeys: [...scope],
    });
  } catch {
    return failResponse(500, 'internal_error');
  }
}
