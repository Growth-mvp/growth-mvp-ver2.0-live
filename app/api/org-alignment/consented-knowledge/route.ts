import { NextRequest } from 'next/server';
import { ConsentedOrgKnowledgeInputSchema } from '@/lib/orgAlignment/consentedKnowledge';
import { authorizeOrgKnowledgeOwner, orgKnowledgeJson } from '@/lib/orgAlignment/consentedKnowledgeAuth';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const OWNER_COLUMNS = 'id, source_case_id, title, summary, structured_content, content_version, purpose, audience_roles, expires_at, share_consent_at, ai_reuse_consent_at, approval_status, created_at, updated_at, approved_at, revoked_at';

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
  const { data: ownedCase, error: caseError } = await access.admin.from('org_alignment_cases')
    .select('id, status, visibility_mode')
    .eq('id', input.sourceCaseId).eq('company_id', access.companyId)
    .eq('visibility_mode', 'private').eq('status', 'generated').maybeSingle();
  if (caseError) return orgKnowledgeJson({ error: 'source_case_read_failed' }, 503);
  const { data: ownership, error: ownershipError } = await access.admin.from('org_alignment_case_owners')
    .select('case_id').eq('case_id', input.sourceCaseId).eq('user_id', access.userId).maybeSingle();
  if (ownershipError) return orgKnowledgeJson({ error: 'source_case_read_failed' }, 503);
  if (!ownedCase || !ownership) return orgKnowledgeJson({ error: 'source_case_not_owned' }, 404);
  const { data: duplicate, error: duplicateError } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .select('id').eq('company_id', access.companyId).eq('owner_user_id', access.userId).eq('source_case_id', input.sourceCaseId).maybeSingle();
  if (duplicateError) return orgKnowledgeJson({ error: 'duplicate_check_failed' }, 503);
  if (duplicate) return orgKnowledgeJson({ error: 'case_already_shared' }, 409);
  const now = Date.now();
  const expiresAt = Date.parse(input.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + 366 * 86400000) {
    return orgKnowledgeJson({ error: 'invalid_expiry' }, 400);
  }
  const consentAt = new Date(now).toISOString();
  const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge').insert({
    company_id: access.companyId,
    owner_user_id: access.userId,
    source_case_id: input.sourceCaseId,
    title: input.title,
    summary: input.summary,
    structured_content: input.structuredContent,
    content_version: input.contentVersion,
    confirmed_content: `${input.title}\n${input.summary}`.slice(0, 4000),
    purpose: 'org_change_consultation',
    audience_roles: input.audienceRoles,
    expires_at: input.expiresAt,
    share_consent_at: consentAt,
    ai_reuse_consent_at: input.aiReuseConsent ? consentAt : null,
    approval_status: 'pending_review',
  }).select(OWNER_COLUMNS).single();
  if (error?.code === '23505') return orgKnowledgeJson({ error: 'case_already_shared' }, 409);
  if (error || !data) return orgKnowledgeJson({ error: 'save_failed' }, 503);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_SHARED', targetType: 'org_alignment_consented_ai_knowledge', targetId: data.id, metadata: { aiReuseConsent: input.aiReuseConsent, audienceRoles: input.audienceRoles } });
  return orgKnowledgeJson({ item: data }, 201);
}
