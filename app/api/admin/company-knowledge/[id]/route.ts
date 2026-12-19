import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { CompanyKnowledgeDraftSchema } from '@/lib/companyKnowledge/schema';
import { logAuditEvent } from '@/lib/server/auditLog';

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
    .select('id, approval_status, expires_at').eq('company_id', access.companyId).eq('id', id).maybeSingle();
  if (readError) return knowledgeJson({ error: 'read_failed' }, 503);
  if (!current) return knowledgeJson({ error: 'not_found' }, 404);

  if (body.action === 'approve') {
    if (current.approval_status !== 'draft') return knowledgeJson({ error: 'invalid_state' }, 409);
    if (Date.parse(current.expires_at) <= Date.now()) return knowledgeJson({ error: 'expired_draft' }, 409);
    const { data, error } = await access.admin.from('company_knowledge_items').update({
      approval_status: 'approved', approved_by: access.userId, approved_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'draft').select('id').maybeSingle();
    if (error?.code === '23P01') return knowledgeJson({ error: 'version_period_overlap' }, 409);
    if (error || !data) return knowledgeJson({ error: 'approve_failed' }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_APPROVED', targetType: 'company_knowledge_item', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'approved' });
  }

  if (body.action === 'revoke') {
    if (current.approval_status !== 'approved') return knowledgeJson({ error: 'invalid_state' }, 409);
    const { error } = await access.admin.from('company_knowledge_items').update({
      approval_status: 'revoked', revoked_by: access.userId, revoked_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'approved');
    if (error) return knowledgeJson({ error: 'revoke_failed' }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_REVOKED', targetType: 'company_knowledge_item', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'revoked' });
  }

  if (body.action === 'edit_draft') {
    if (current.approval_status !== 'draft') return knowledgeJson({ error: 'approved_version_is_immutable' }, 409);
    const { action: _action, ...draftBody } = body;
    const parsed = CompanyKnowledgeDraftSchema.safeParse(draftBody);
    if (!parsed.success) return knowledgeJson({ error: 'invalid_payload', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);
    const input = parsed.data;
    const { error } = await access.admin.from('company_knowledge_items').update({
      topic_key: input.topicKey, kind: input.kind, title: input.title, summary: input.summary,
      version_no: input.versionNo, effective_from: input.effectiveFrom, effective_until: input.effectiveUntil ?? null,
      expires_at: input.expiresAt, source_label: input.sourceLabel, audience_roles: input.audienceRoles,
      target_job_titles: input.targetJobTitles, target_grades: input.targetGrades, survey_name: input.surveyName ?? null,
      survey_period_from: input.surveyPeriodFrom ?? null, survey_period_until: input.surveyPeriodUntil ?? null,
      survey_questions: input.surveyQuestions ?? null, target_population: input.targetPopulation ?? null,
      population_count: input.populationCount ?? null, response_count: input.responseCount ?? null,
      usage_scope: input.usageScope ?? null, updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'draft');
    if (error?.code === '23505') return knowledgeJson({ error: 'version_exists' }, 409);
    if (error) return knowledgeJson({ error: 'save_failed' }, 503);
    const { error: deleteChunksError } = await access.admin.from('company_knowledge_item_chunks').delete().eq('item_id', id).eq('company_id', access.companyId);
    if (deleteChunksError) return knowledgeJson({ error: 'chunk_update_failed' }, 503);
    if (input.knowledgeChunks?.length) {
      const { error: chunkError } = await access.admin.from('company_knowledge_item_chunks').insert(input.knowledgeChunks.map((chunk, index) => ({
        company_id: access.companyId, item_id: id, chunk_no: index,
        heading: chunk.heading, content: chunk.content, source_ref: chunk.sourceRef,
      })));
      if (chunkError) return knowledgeJson({ error: 'chunk_update_failed' }, 503);
    }
    return knowledgeJson({ ok: true });
  }

  return knowledgeJson({ error: 'invalid_action' }, 400);
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!UUID.test(id)) return knowledgeJson({ error: 'invalid_payload' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { error } = await access.admin.from('company_knowledge_items').delete().eq('company_id', access.companyId).eq('id', id);
  if (error) return knowledgeJson({ error: 'delete_failed' }, 503);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_DELETED', targetType: 'company_knowledge_item', targetId: id });
  return knowledgeJson({ ok: true });
}
