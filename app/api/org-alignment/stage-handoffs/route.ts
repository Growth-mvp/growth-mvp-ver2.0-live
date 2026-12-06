import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { canAdoptCandidate } from '@/lib/cascade/stage3Candidates';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { isStage4DocumentScreenEnabled } from '@/lib/stage4/plan/documentScreenFlag';
import type { HandoffProject, StageHandoff } from '@/lib/orgAlignment/stageHandoff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const uuid = z.string().uuid();
const stage = z.enum(['stage3', 'stage4']);
const publishedAt = z.string().datetime({ offset: true });
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('send'), topicId: uuid, stage, publishedAt }),
  z.object({ action: z.literal('adopt'), candidateId: uuid, stage, strategyId: uuid, projectId: z.string().trim().min(1).max(200), publishedAt }),
]);
const fields = 'id, shared_topic_id, target_stage, title, summary, owner, due_date, status, source_published_at, adopted_destination, org_alignment_shared_topics!inner(title, published_at)';
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function visibleCandidates(data: unknown): StageHandoff[] {
  return ((data ?? []) as StageHandoff[]).map((item) => {
    const topic = item.org_alignment_shared_topics;
    if (item.source_published_at === topic.published_at) return item;
    // 再公開で取り除いた説明や担当を、過去の候補から表示しない。
    return { ...item, title: topic.title, summary: '', owner: null, due_date: null };
  });
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const company = uuid.safeParse(params.get('companyId'));
  const topic = uuid.safeParse(params.get('topicId'));
  const target = stage.safeParse(params.get('stage'));
  const strategy = uuid.safeParse(params.get('strategyId'));
  if (!company.success || (!topic.success && (!target.success || !strategy.success))) {
    return json({ error: '会社と表示対象を確認してください。' }, 400);
  }
  const admin = getSupabaseAdmin();
  const actor = await getAuthUserIdFromBearer(admin, req);
  if (!actor) return json({ error: 'ログインしてください。' }, 401);
  const membership = await requireMembership(admin, actor, company.data);
  if (!membership) return json({ error: 'この会社のデータは閲覧できません。' }, 403);

  const query = admin.from('org_alignment_stage_reflection_candidates').select(fields)
    .eq('company_id', company.data).eq('org_alignment_shared_topics.company_id', company.data)
    .eq('org_alignment_shared_topics.publication_state', 'published').not('source_published_at', 'is', null)
    .in('status', ['pending', 'accepted']).order('created_at', { ascending: false });
  if (topic.success) {
    const result = await query.eq('shared_topic_id', topic.data);
    if (result.error) return json({ error: '反映候補を取得できませんでした。' }, 503);
    return json({ candidates: visibleCandidates(result.data), canSend: membership.role === 'admin' });
  }
  if (!target.success || !strategy.success) return json({ error: '戦略を選んでください。' }, 400);

  const savedStrategy = await admin.from('strategy_data').select('departments')
    .eq('id', strategy.data).eq('company_id', company.data).maybeSingle();
  if (savedStrategy.error) return json({ error: '保存した戦略を取得できませんでした。' }, 503);
  if (!savedStrategy.data) return json({ error: 'この戦略は閲覧できません。' }, 404);
  const result = await query.eq('target_stage', target.data);
  if (result.error) return json({ error: '反映候補を取得できませんでした。' }, 503);
  const candidates = visibleCandidates(result.data).filter((item) =>
    item.status === 'pending' || item.adopted_destination?.strategyId === strategy.data);
  const canAdopt = canAdoptCandidate(membership.role);
  const projects: HandoffProject[] = [];
  if (canAdopt && candidates.some((item) => item.status === 'pending')) {
    const useDocuments = target.data === 'stage4' && isStage4DocumentScreenEnabled();
    let savedPlans = new Set<string>();
    if (target.data === 'stage4') {
      const planQuery = useDocuments
        ? admin.from('stage4_plan_documents').select('project_id').eq('status', 'DRAFT')
        : admin.from('okrs').select('project_id').eq('is_deleted', false);
      const plans = await planQuery.eq('company_id', company.data).eq('strategy_id', strategy.data);
      if (plans.error) return json({ error: '保存した実行計画を確認できませんでした。' }, 503);
      savedPlans = new Set((plans.data ?? []).map(({ project_id }) => project_id));
    }

    const departments = savedStrategy.data.departments;
    const counts = new Map<string, number>();
    for (const dept of Array.isArray(departments) ? departments : []) {
      for (const project of Array.isArray(dept?.projects) ? dept.projects : []) {
        if (typeof project?.id !== 'string' && typeof project?.id !== 'number') continue;
        const projectId = String(project.id);
        counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
        if (!projectId.trim() || typeof dept.name !== 'string' || !dept.name.trim() ||
          typeof project.title !== 'string' || !project.title.trim() || !isProjectActive(project)) continue;
        projects.push({ projectId, projectTitle: project.title, departmentName: dept.name,
          canLink: target.data === 'stage3' || savedPlans.has(projectId) || (!useDocuments && ['review', 'approved'].includes(project.planStatus)) });
      }
    }
    return json({ candidates, canAdopt, projects: projects.filter((item) => counts.get(item.projectId) === 1) });
  }
  return json({ candidates, canAdopt, projects });
}

export async function POST(req: NextRequest) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!company.success || !parsed.success) return json({ error: '操作内容を確認してください。' }, 400);
  const body = parsed.data;
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const member = await requireMembership(admin, mfa.userId, company.data);
  if (!member || (body.action === 'send' ? member.role !== 'admin' : !canAdoptCandidate(member.role))) {
    return json({ error: 'この操作を行う権限がありません。' }, 403);
  }

  const context = { p_company: company.data, p_actor: mfa.userId, p_stage: body.stage };
  const { data, error } = body.action === 'send'
    ? await admin.rpc('org_alignment_send_stage_handoff', { ...context, p_topic: body.topicId, p_published_at: body.publishedAt })
    : await admin.rpc('org_alignment_adopt_stage_handoff', { ...context, p_candidate: body.candidateId,
      p_strategy: body.strategyId, p_project: body.projectId, p_document_plan: isStage4DocumentScreenEnabled(),
      p_source_published_at: body.publishedAt });
  if (error?.code === '42501') return json({ error: 'この操作を行う権限がありません。' }, 403);
  if (error?.code === 'P0002') return json({ error: '公開論点または保存先を確認できません。再読み込みしてください。' }, 404);
  if (error?.code === 'PT409' || error?.code === '40001') {
    const message = error.message === 'plan_not_saved' ? 'STAGE4で実行計画を保存してから、もう一度お試しください。'
      : error.message === 'already_linked' ? 'この候補の採用先はすでに記録されています。'
      : '公開内容が更新されました。管理者が最新版を送ってから、もう一度お試しください。';
    return json({ error: message }, 409);
  }
  if (error) return json({ error: '反映候補を保存できませんでした。' }, 503);
  return json(body.action === 'send' ? { candidateId: data } : { destination: data });
}
