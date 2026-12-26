import { splitStage2Answers } from '@/lib/stage2/inputProvenance';
import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { extractAuditMetadata, logAuditEvent } from '@/lib/server/auditLog';
import { departmentsMatch, projectId, requestSchema } from '@/lib/autopilot/schema';
import { currentMonthInJapan, makeSnapshot } from '@/lib/autopilot/snapshot';
import { generateDepartments, generateExecution, generateMidtermDraft, generateStrategy, InvalidDraftError, proposeStage2Inputs } from '@/lib/autopilot/generate';
import { canRunAutoPilot } from '@/lib/autopilot/permission';

import { isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import { collectPublicData } from '@/lib/autopilot/publicData';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const STRATEGY_FIELDS = [
  'id', 'company_id', 'revision', 'company_name', 'industry', 'business_content', 'customer_segment',
  'mission', 'vision', 'value', 'ceo_intent', 'thought', 'strength', 'weakness', 'opportunity', 'threat', 'answers12', 'business_segments', 'stage1_issues',
  'company_targets', 'final_story_draft', 'departments', 'is_listed', 'finance_pl', 'finance_summary', 'csv_finance_data', 'pbr_manual',
].join(',');

function respond(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED !== 'true') {
    return respond({ error: 'AutoPilotは現在利用できません。' }, 404);
  }

  let activeStep: string | undefined;
  let activeStepStartedAt: number | undefined;
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, request);
    if (!userId) return respond({ error: '再ログインしてください。' }, 401);

    const raw = await request.text();
    if (raw.length > 96_000) return respond({ error: '入力データが大きすぎます。' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return respond({ error: '入力を読み取れませんでした。' }, 400);
    }
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return respond({ error: 'AutoPilotの入力を確認できませんでした。' }, 400);
    const input = parsed.data;
    const { companyId, strategyId, step } = input;
    activeStep = step;
    activeStepStartedAt = Date.now();
    const membership = await requireMembership(admin, userId, companyId);
    if (!canRunAutoPilot(membership?.role)) {
      return respond({ error: 'この会社のAutoPilotは、会社の管理者（admin）だけが実行できます。' }, 403);
    }

    const { data: row, error } = await admin.from('strategy_data').select(STRATEGY_FIELDS)
      .eq('id', strategyId).eq('company_id', companyId).maybeSingle();
    if (error) return respond({ error: '登録済みの戦略データを読み込めませんでした。' }, 500);
    if (!row) return respond({ error: '対象の会社に保存済みの戦略データがありません。' }, 404);
    const registered = row as unknown as Record<string, unknown>;
    const result = makeSnapshot(registered, currentMonthInJapan());
    if (!result.ok) {
      const message = result.reason === 'department_limit'
        ? '現在のAutoPilotは8部門まで対応しています。'
        : '会社名を含む会社情報を保存してから実行してください。';
      return respond({ error: message }, 422);
    }
    const { snapshot } = result;
    if (step === 'stage1') {
      if (input.checkOnly) return respond({ snapshot });
      const collected = await (input.officialUrl ? collectPublicData(snapshot, request.signal, input.officialUrl) : collectPublicData(snapshot, request.signal));
      const publicData = collected?.evidence;
      const enriched = { ...snapshot, publicData, stage1Inputs: collected?.stage1Inputs };
      await logAuditEvent({
        actorUserId: userId, companyId, action: 'AUTOPILOT_DRAFT_STARTED',
        targetType: 'strategy_data', targetId: strategyId, ...extractAuditMetadata(request),
      });
      return respond({ snapshot: enriched });
    }

    if (step === 'stage2-midterm') {
      if (snapshot.baseRevision !== input.expectedRevision) return respond({ error: '戦略案が更新されました。' }, 409);
      const { final_story_draft: finalStory, strength, weakness, opportunity, threat, answers12 } = registered;
      if (!isValidFinalStoryDraft(finalStory) || !snapshot.targets.length) {
        return respond({ error: '最終戦略案と業績目標を保存してから中計設計を作成してください。' }, 422);
      }
      const { human, ai } = splitStage2Answers(answers12);
      const { conclusion, ...midtermStrategy } = await generateMidtermDraft(snapshot, { finalStory, strength, weakness, opportunity, threat, humanAnswers: human, aiProposals: ai }, request.signal);
      console.info('[autopilot] stage2-midterm route completed', {
        durationMs: Date.now() - (activeStepStartedAt ?? Date.now()),
        hasTargetVision: Boolean(midtermStrategy.targetVisionForMidterm),
        priorityThemeCount: midtermStrategy.priorityStrategicThemes?.length ?? 0,
        decisionCriteriaCount: midtermStrategy.companyWideDecisionCriteria?.length ?? 0,
        deploymentPrincipleCount: midtermStrategy.deploymentPrinciplesForUnits?.length ?? 0,
      });
      return respond({ midtermStrategy, conclusion });
    }

    if (input.revision !== snapshot.revision || input.asOfMonth !== snapshot.asOfMonth) {
      return respond({ error: '参照元の登録情報または基準月が変わりました。新しく作成してください。', code: 'SOURCE_CHANGED' }, 409);
    }
    if (input.publicData && input.publicData.companyName !== snapshot.companyName) {
      return respond({ error: '公開情報の会社名と登録情報が一致しません。' }, 422);
    }
    const enriched = { ...snapshot, publicData: input.publicData };
    if (snapshot.stage1Blockers?.length) {
      return respond({
        error: 'STAGE1の入力または論点整理が未完了です。',
        code: 'STAGE1_INCOMPLETE', blockers: snapshot.stage1Blockers,
      }, 422);
    }
    if (step === 'stage2-inputs') {
      const { thought, strength, weakness, opportunity, threat, answers12 } = registered;
      return respond({ proposal: await proposeStage2Inputs(enriched, { thought, strength, weakness, opportunity, threat, answers12 }, request.signal) });
    }
    if (step === 'stage2') return respond({ strategy: await generateStrategy(enriched, request.signal) });
    if (step === 'stage3') return respond({ departments: await generateDepartments(enriched, input.strategy, request.signal) });

    if (!departmentsMatch(input.departments, snapshot, input.strategy)) {
      return respond({ error: '部門戦略の下書きと登録情報が一致しません。' }, 422);
    }
    const department = input.departments.departments.find(({ departmentId }) => departmentId === input.departmentId);
    if (!department) return respond({ error: '施策の下書きが見つかりません。' }, 422);
    const plan = await generateExecution(enriched, input.strategy, department, request.signal);
    return respond({ projectId: projectId(department.departmentId), plan });
  } catch (error) {
    if (error instanceof InvalidDraftError) {
      console.warn('[autopilot] Invalid draft', { step: activeStep, reason: error.reason,
        durationMs: activeStepStartedAt ? Date.now() - activeStepStartedAt : undefined });
      const phase = activeStep === 'stage2-midterm' ? '中計設計' : activeStep === 'stage2-inputs' ? '経営者の思い・MVV・SWOTの入力案' : 'たたき台';
      const reason = error.reason === 'incomplete'
        ? 'AIの応答が途中で終わりました。'
        : error.reason === 'refused'
          ? 'AIから生成結果が返りませんでした。'
          : 'AIの応答を所定の形式で読み取れませんでした。';
      return respond({ error: `${phase}を作成できませんでした。${reason}保存済みの内容から再開できます。`,
        code: 'INVALID_DRAFT', step: activeStep, reason: error.reason }, 502);
    }
    const kind = error instanceof Error ? error.name : 'UnknownError';
    console.error('[autopilot] Draft step failed', { kind, step: activeStep,
      durationMs: activeStepStartedAt ? Date.now() - activeStepStartedAt : undefined });
    return respond({ error: 'たたき台の作成を続けられませんでした。時間をおいて再開してください。' }, 502);
  }
}
