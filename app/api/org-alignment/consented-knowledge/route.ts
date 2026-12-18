import { NextRequest } from 'next/server';
import { ConsentedOrgKnowledgeInputSchema } from '@/lib/orgAlignment/consentedKnowledge';
import { authorizeOrgKnowledgeOwner, orgKnowledgeJson } from '@/lib/orgAlignment/consentedKnowledgeAuth';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const OWNER_COLUMNS = 'id, title, summary, purpose, audience_roles, expires_at, share_consent_at, ai_reuse_consent_at, approval_status, created_at, updated_at, approved_at, revoked_at';

export async function GET(req: NextRequest) {
  const access = await authorizeOrgKnowledgeOwner(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .select(OWNER_COLUMNS).eq('company_id', access.companyId).eq('owner_user_id', access.userId).order('created_at', { ascending: false });
  if (error) return orgKnowledgeJson({ error: 'list_failed' }, 503);
  return orgKnowledgeJson({ items: data ?? [] });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = ConsentedOrgKnowledgeInputSchema.safeParse(body);
  if (!parsed.success) return orgKnowledgeJson({ error: 'invalid_input', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);
  const input = parsed.data;
  const access = await authorizeOrgKnowledgeOwner(req, input.companyId);
  if ('response' in access) return access.response;
  const now = Date.now();
  const expiresAt = Date.parse(input.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + 366 * 86400000) {
    return orgKnowledgeJson({ error: 'invalid_expiry' }, 400);
  }
  const consentAt = new Date(now).toISOString();
  const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge').insert({
    company_id: access.companyId,
    owner_user_id: access.userId,
    title: input.title,
    summary: input.summary,
    purpose: 'org_change_consultation',
    audience_roles: input.audienceRoles,
    expires_at: input.expiresAt,
    share_consent_at: consentAt,
    ai_reuse_consent_at: input.aiReuseConsent ? consentAt : null,
    approval_status: 'pending_review',
  }).select(OWNER_COLUMNS).single();
  if (error || !data) return orgKnowledgeJson({ error: 'save_failed' }, 503);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_SHARED', targetType: 'org_alignment_consented_ai_knowledge', targetId: data.id, metadata: { aiReuseConsent: input.aiReuseConsent, audienceRoles: input.audienceRoles } });
  return orgKnowledgeJson({ item: data }, 201);
}
