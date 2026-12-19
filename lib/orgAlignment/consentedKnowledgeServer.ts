import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildConsentedOrgKnowledgeContext, isOrgAlignmentKnowledgeQuery, searchConsentedOrgKnowledge } from './consentedKnowledge';
import type { ConsentedOrgKnowledgeRow, OrgKnowledgeRole } from './consentedKnowledge';

const COLUMNS = [
  'id', 'company_id', 'owner_user_id', 'source_case_id', 'title', 'summary', 'structured_content', 'content_version', 'confirmed_content', 'purpose', 'audience_roles', 'expires_at',
  'share_consent_at', 'ai_reuse_consent_at', 'approval_status', 'created_at', 'updated_at',
  'approved_by', 'approved_at', 'revoked_by', 'revoked_at',
].join(',');

/** Fetch fresh data for each relevant question; never cache or use private drafts/admin aggregates. */
export async function loadConsentedOrgKnowledgeContext(
  admin: SupabaseClient,
  params: {
    companyId: string;
    userId: string;
    memberRole: OrgKnowledgeRole;
    question: string;
    consultationQuery: string;
    now?: Date;
  },
): Promise<string> {
  const query = params.consultationQuery.trim() || params.question;
  if (!isOrgAlignmentKnowledgeQuery(params.question) && !isOrgAlignmentKnowledgeQuery(query)) return '';
  const now = params.now ?? new Date();
  const { data, error } = await admin.from('org_alignment_consented_ai_knowledge')
    .select(COLUMNS)
    .eq('company_id', params.companyId)
    .neq('owner_user_id', params.userId)
    .eq('approval_status', 'approved')
    .not('share_consent_at', 'is', null)
    .not('ai_reuse_consent_at', 'is', null)
    .is('revoked_at', null)
    .gt('expires_at', now.toISOString())
    .contains('audience_roles', [params.memberRole])
    .limit(500);
  if (error) return '';
  const scope = { companyId: params.companyId, userId: params.userId, memberRole: params.memberRole };
  const result = searchConsentedOrgKnowledge(query, (data ?? []) as unknown as ConsentedOrgKnowledgeRow[], scope, 3, now);
  return buildConsentedOrgKnowledgeContext(result.hits);
}
