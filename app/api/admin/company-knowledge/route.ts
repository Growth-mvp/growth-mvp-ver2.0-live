import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { CompanyKnowledgeDraftSchema } from '@/lib/companyKnowledge/schema';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SELECT_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'approval_status', 'created_by', 'created_at', 'updated_at', 'approved_by',
  'approved_at', 'revoked_by', 'revoked_at',
].join(',');

export async function GET(req: NextRequest) {
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('company_knowledge_items')
    .select(SELECT_COLUMNS).eq('company_id', access.companyId).order('topic_key').order('version_no', { ascending: false });
  if (error) return knowledgeJson({ error: 'list_failed' }, 503);
  return knowledgeJson({ items: data ?? [] });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return knowledgeJson({ error: 'invalid_payload' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, (body as Record<string, unknown>).companyId);
  if ('response' in access) return access.response;
  const parsed = CompanyKnowledgeDraftSchema.safeParse(body);
  if (!parsed.success) return knowledgeJson({ error: 'invalid_payload', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);

  const input = parsed.data;
  const { data, error } = await access.admin.from('company_knowledge_items').insert({
    company_id: access.companyId,
    topic_key: input.topicKey,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    version_no: input.versionNo,
    effective_from: input.effectiveFrom,
    effective_until: input.effectiveUntil ?? null,
    expires_at: input.expiresAt,
    source_label: input.sourceLabel,
    audience_roles: input.audienceRoles,
    target_job_titles: input.targetJobTitles,
    target_grades: input.targetGrades,
    survey_name: input.surveyName ?? null,
    survey_period_from: input.surveyPeriodFrom ?? null,
    survey_period_until: input.surveyPeriodUntil ?? null,
    survey_questions: input.surveyQuestions ?? null,
    target_population: input.targetPopulation ?? null,
    population_count: input.populationCount ?? null,
    response_count: input.responseCount ?? null,
    usage_scope: input.usageScope ?? null,
    approval_status: 'draft',
    created_by: access.userId,
  }).select('id, approval_status').single();
  if (error || !data) return knowledgeJson({ error: error?.code === '23505' ? 'version_exists' : 'save_failed' }, error?.code === '23505' ? 409 : 503);

  if (input.knowledgeChunks?.length) {
    const chunkRows = input.knowledgeChunks.map((chunk, index) => ({
      company_id: access.companyId, item_id: data.id, chunk_no: index,
      heading: chunk.heading, content: chunk.content, source_ref: chunk.sourceRef,
    }));
    const { error: chunkError } = await access.admin.from('company_knowledge_item_chunks').insert(chunkRows);
    if (chunkError) {
      // A draft without its reviewed chunks is not an import success. Remove the draft as well.
      await access.admin.from('company_knowledge_items').delete().eq('company_id', access.companyId).eq('id', data.id).eq('approval_status', 'draft');
      return knowledgeJson({ error: 'chunk_save_failed' }, 503);
    }
  }

  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_DRAFT_CREATED', targetType: 'company_knowledge_item', targetId: data.id });
  return knowledgeJson({ item: data }, 201);
}
