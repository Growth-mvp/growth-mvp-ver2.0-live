import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { CompanyKnowledgeDraftSchema } from '@/lib/companyKnowledge/schema';
import { logAuditEvent } from '@/lib/server/auditLog';
import { screenKnowledgeDraft } from '@/lib/companyKnowledge/safety';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SELECT_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'survey_metrics', 'approval_status', 'created_by', 'created_at', 'updated_at', 'approved_by',
  'approved_at', 'revoked_by', 'revoked_at', 'content_version', 'parse_status', 'parse_warnings',
].join(',');

export async function GET(req: NextRequest) {
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('company_knowledge_items')
    .select(SELECT_COLUMNS).eq('company_id', access.companyId).order('topic_key').order('version_no', { ascending: false });
  if (error) return knowledgeJson({ error: 'list_failed' }, 503);
  const rows = (data ?? []) as unknown as Array<Record<string, unknown> & { id: string }>;
  const ids = rows.map((item) => item.id);
  const chunksResult = ids.length
    ? await access.admin.from('company_knowledge_item_chunks').select('id,item_id,chunk_no,heading,content,source_ref,reviewed,auto_safety_status').eq('company_id', access.companyId).in('item_id', ids).order('chunk_no')
    : { data: [], error: null };
  if (chunksResult.error) return knowledgeJson({ error: 'list_failed' }, 503);
  const chunks = (chunksResult.data ?? []) as Array<{ id: string; item_id: string; chunk_no: number; heading: string; content: string; source_ref: string; reviewed: boolean; auto_safety_status: 'safe' | 'held' | 'pending' }>;
  const chunksByItem = new Map<string, typeof chunks>();
  for (const chunk of chunks) chunksByItem.set(chunk.item_id, [...(chunksByItem.get(chunk.item_id) ?? []), chunk]);
  return knowledgeJson({ items: rows.map((item) => ({ ...item, knowledge_chunks: chunksByItem.get(item.id) ?? [] })) });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return knowledgeJson({ error: 'invalid_payload' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, (body as Record<string, unknown>).companyId);
  if ('response' in access) return access.response;
  const parsed = CompanyKnowledgeDraftSchema.safeParse(body);
  if (!parsed.success) return knowledgeJson({ error: 'invalid_payload', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);

  const input = parsed.data;
  const isSurvey = input.kind === 'survey_summary' || input.kind === 'organization_assessment_summary';
  const screening = screenKnowledgeDraft(input, isSurvey);
  if (!screening.title || !screening.sourceLabel || !screening.summary) return knowledgeJson({ error: 'required_text_held_by_safety_screen' }, 400);
  if (isSurvey && (!screening.surveyMetrics || (!screening.surveyMetrics.metrics.numericQuestions.length && !screening.surveyMetrics.metrics.freeTextQuestions.length))) return knowledgeJson({ error: 'survey_aggregate_held_by_safety_screen' }, 400);
  const screenedChunks = screening.chunks.safe;
  const heldChunkCount = screening.heldCount;
  const item = {
    topic_key: input.topicKey, kind: input.kind, title: screening.title, summary: screening.summary,
    version_no: input.versionNo, effective_from: input.effectiveFrom ?? null, effective_until: input.effectiveUntil ?? null,
    expires_at: input.expiresAt, source_label: screening.sourceLabel, audience_roles: input.audienceRoles,
    target_job_titles: input.targetJobTitles, target_grades: input.targetGrades,
    survey_name: screening.surveyName ?? null, survey_period_from: input.surveyPeriodFrom ?? null,
    survey_period_until: input.surveyPeriodUntil ?? null, survey_questions: screening.surveyQuestions ?? null,
    target_population: screening.targetPopulation ?? null, population_count: input.populationCount ?? null,
    response_count: input.responseCount ?? null, usage_scope: screening.usageScope ?? null, survey_metrics: screening.surveyMetrics ?? null,
    parse_status: input.parseStatus, parse_warnings: input.parseWarnings,
  };
  const { data, error } = await access.admin.rpc('save_company_knowledge_draft_with_chunks', {
    p_actor_id: access.userId, p_company_id: access.companyId, p_item_id: input.itemId ?? null,
    p_expected_content_version: input.expectedContentVersion ?? null, p_item: item,
    p_chunks: screenedChunks, p_mark_chunks_reviewed: input.knowledgeChunksReviewed,
  });
  const saved = Array.isArray(data) ? data[0] : null;
  if (error || !saved) {
    if (['PT409', '40001'].includes(error?.code ?? '')) return knowledgeJson({ error: 'content_version_conflict' }, 409);
    if (error?.code === '23505') return knowledgeJson({ error: 'version_exists' }, 409);
    if (error?.code === '42501') return knowledgeJson({ error: 'admin_required' }, 403);
    return knowledgeJson({ error: 'save_failed' }, 503);
  }
  const coverageResult = await access.admin.rpc('set_company_knowledge_parse_coverage', {
    p_actor_id: access.userId, p_company_id: access.companyId, p_item_id: saved.item_id,
    p_parse_status: input.parseStatus, p_parse_warnings: input.parseWarnings,
  });
  if (coverageResult.error) return knowledgeJson({ error: 'parse_coverage_save_failed', item: { id: saved.item_id, content_version: saved.content_version }, heldChunkCount }, 503);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: input.itemId ? 'COMPANY_KNOWLEDGE_DRAFT_UPDATED' : 'COMPANY_KNOWLEDGE_DRAFT_CREATED', targetType: 'company_knowledge_item', targetId: saved.item_id });
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_DETAILS_AUTO_SCREENED', targetType: 'company_knowledge_item', targetId: saved.item_id, metadata: { safeCount: screenedChunks.length, heldCount: heldChunkCount, administratorReviewed: input.knowledgeChunksReviewed } });
  return knowledgeJson({ item: { id: saved.item_id, approval_status: 'draft', content_version: saved.content_version }, heldChunkCount }, input.itemId ? 200 : 201);
}
