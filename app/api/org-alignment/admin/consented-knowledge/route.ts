import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const COLUMNS = 'id, company_id, title, summary, structured_content, content_version, purpose, audience_roles, expires_at, share_consent_at, ai_reuse_consent_at, approval_status, created_at, approved_at, revoked_at';

export async function GET(req: NextRequest) {
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .select(COLUMNS).eq('company_id', access.companyId).not('ai_reuse_consent_at', 'is', null).order('created_at', { ascending: false }).limit(200);
  if (error) return knowledgeJson({ error: 'review_list_failed' }, 503);
  return knowledgeJson({ items: data ?? [] });
}
