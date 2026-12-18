import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildCompanyKnowledgeContextBlock, isCompanyKnowledgeQuery, searchEligibleCompanyKnowledge } from './retriever';
import type { CompanyKnowledgeRow } from './schema';

const KNOWLEDGE_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'approval_status', 'approved_at', 'revoked_at',
].join(',');

/** Each question gets a fresh company-scoped read; dynamic approved content is never cached. */
export async function loadCompanyKnowledgeContext(
  admin: SupabaseClient,
  params: { companyId: string; userId: string; memberRole: 'admin' | 'manager' | 'member'; question: string; consultationQuery: string; now?: Date },
): Promise<string> {
  const consultationQuery = params.consultationQuery.trim() || params.question;
  if (!isCompanyKnowledgeQuery(params.question) && !isCompanyKnowledgeQuery(consultationQuery)) return '';
  const [profileResult, knowledgeResult] = await Promise.all([
    admin.from('user_company_profiles').select('job_title, grade_label, knowledge_target_verified_at')
      .eq('company_id', params.companyId).eq('user_id', params.userId).maybeSingle(),
    admin.from('company_knowledge_items').select(KNOWLEDGE_COLUMNS)
      .eq('company_id', params.companyId).eq('approval_status', 'approved').limit(500),
  ]);
  if (knowledgeResult.error) return buildCompanyKnowledgeContextBlock([]);

  const scope = {
    companyId: params.companyId,
    userId: params.userId,
    memberRole: params.memberRole,
    jobTitle: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.job_title ?? null),
    gradeLabel: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.grade_label ?? null),
  } as const;
  const result = searchEligibleCompanyKnowledge(
    consultationQuery,
    (knowledgeResult.data ?? []) as unknown as CompanyKnowledgeRow[],
    scope,
    4,
    params.now ?? new Date(),
  );
  return buildCompanyKnowledgeContextBlock(result.hits);
}
