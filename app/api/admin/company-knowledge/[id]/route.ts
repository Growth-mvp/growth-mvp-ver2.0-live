import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { CompanyKnowledgeDraftSchema } from '@/lib/companyKnowledge/schema';
import { logAuditEvent } from '@/lib/server/auditLog';
import { screenKnowledgeDraft } from '@/lib/companyKnowledge/safety';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function PATCH(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!UUID.test(id) || !body) return knowledgeJson({ error: 'invalid_payload' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, body.companyId);
  if ('response' in access) return access.response;

  const { data: current, error: readError } = await access.admin.from('company_knowledge_items')
    .select('id, approval_status, expires_at, content_version').eq('company_id', access.companyId).eq('id', id).maybeSingle();
  if (readError) return knowledgeJson({ error: 'read_failed' }, 503);
  if (!current) return knowledgeJson({ error: 'not_found' }, 404);

  if (body.action === 'approve') {
    if (!Number.isInteger(body.expectedContentVersion) || (body.expectedContentVersion as number) < 1) return knowledgeJson({ error: 'content_version_required' }, 400);
    const { data, error } = await access.admin.rpc('approve_company_knowledge_item', {
      p_actor_id: access.userId, p_company_id: access.companyId, p_item_id: id,
      p_expected_content_version: body.expectedContentVersion,
    });
    if (error?.code === '23P01') return knowledgeJson({ error: 'version_period_overlap' }, 409);
    if (error?.code === 'PT409' || error?.code === '40001') return knowledgeJson({ error: 'content_version_conflict' }, 409);
    if (error?.code === '42501') return knowledgeJson({ error: 'admin_required' }, 403);
    if (error) return knowledgeJson({ error: 'approve_failed' }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_REGISTERED', targetType: 'company_knowledge_item', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'approved' });
  }

  if (body.action === 'revoke') {
    if (current.approval_status !== 'approved') return knowledgeJson({ error: 'invalid_state' }, 409);
    const { data, error } = await access.admin.from('company_knowledge_items').update({
      approval_status: 'revoked', revoked_by: access.userId, revoked_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'approved').select('id').maybeSingle();
    if (error) return knowledgeJson({ error: 'revoke_failed' }, 503);
    if (!data) return knowledgeJson({ error: 'content_version_conflict' }, 409);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_REVOKED', targetType: 'company_knowledge_item', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'revoked' });
  }

  if (body.action === 'edit_draft') {
    if (current.approval_status !== 'draft') return knowledgeJson({ error: 'approved_version_is_immutable' }, 409);
    const { action: _action, ...draftBody } = body;
    const parsed = CompanyKnowledgeDraftSchema.safeParse({ ...draftBody, itemId: id });
    if (!parsed.success) return knowledgeJson({ error: 'invalid_payload', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);
    const input = parsed.data;
    const isSurvey = input.kind === 'survey_summary' || input.kind === 'organization_assessment_summary';
    const screening = screenKnowledgeDraft(input, isSurvey);
    if (!screening.title || !screening.sourceLabel || !screening.summary) return knowledgeJson({ error: 'required_text_held_by_safety_screen' }, 400);
    if (isSurvey && (!screening.surveyMetrics || (!screening.surveyMetrics.metrics.numericQuestions.length && !screening.surveyMetrics.metrics.freeTextQuestions.length))) return knowledgeJson({ error: 'survey_aggregate_held_by_safety_screen' }, 400);
    const item = {
      topic_key: input.topicKey, kind: input.kind, title: screening.title, summary: screening.summary,
      version_no: input.versionNo, effective_from: input.effectiveFrom ?? null, effective_until: input.effectiveUntil ?? null,
      expires_at: input.expiresAt, source_label: screening.sourceLabel, audience_roles: input.audienceRoles,
      target_job_titles: input.targetJobTitles, target_grades: input.targetGrades, survey_name: screening.surveyName ?? null,
      survey_period_from: input.surveyPeriodFrom ?? null, survey_period_until: input.surveyPeriodUntil ?? null,
      survey_questions: screening.surveyQuestions ?? null, target_population: screening.targetPopulation ?? null,
      population_count: input.populationCount ?? null, response_count: input.responseCount ?? null, usage_scope: screening.usageScope ?? null,
      survey_metrics: screening.surveyMetrics ?? null,
      parse_status: input.parseStatus, parse_warnings: input.parseWarnings,
    };
    const { data, error } = await access.admin.rpc('save_company_knowledge_draft_with_chunks', {
      p_actor_id: access.userId, p_company_id: access.companyId, p_item_id: id,
      p_expected_content_version: input.expectedContentVersion, p_item: item,
      p_chunks: screening.chunks.safe, p_mark_chunks_reviewed: input.knowledgeChunksReviewed,
    });
    if (error?.code === 'PT409' || error?.code === '40001') return knowledgeJson({ error: 'content_version_conflict' }, 409);
    if (error?.code === '23505') return knowledgeJson({ error: 'version_exists' }, 409);
    if (error?.code === '42501') return knowledgeJson({ error: 'admin_required' }, 403);
    if (error || !data) return knowledgeJson({ error: 'save_failed' }, 503);
    const saved = Array.isArray(data) ? data[0] : null;
    const coverageResult = await access.admin.rpc('set_company_knowledge_parse_coverage', {
      p_actor_id: access.userId, p_company_id: access.companyId, p_item_id: id,
      p_parse_status: input.parseStatus, p_parse_warnings: input.parseWarnings,
    });
    if (coverageResult.error) return knowledgeJson({ error: 'parse_coverage_save_failed', contentVersion: saved?.content_version, heldChunkCount: screening.heldCount }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_DETAILS_AUTO_SCREENED', targetType: 'company_knowledge_item', targetId: id, metadata: { safeCount: screening.chunks.safe.length, heldCount: screening.heldCount, administratorReviewed: input.knowledgeChunksReviewed } });
    return knowledgeJson({ ok: true, contentVersion: saved?.content_version, heldChunkCount: screening.heldCount });
  }

  return knowledgeJson({ error: 'invalid_action' }, 400);
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!UUID.test(id)) return knowledgeJson({ error: 'invalid_payload' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('company_knowledge_items').delete().eq('company_id', access.companyId).eq('id', id).select('id').maybeSingle();
  if (error) return knowledgeJson({ error: 'delete_failed' }, 503);
  if (!data) return knowledgeJson({ error: 'content_version_conflict' }, 409);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_DELETED', targetType: 'company_knowledge_item', targetId: id });
  return knowledgeJson({ ok: true });
}
