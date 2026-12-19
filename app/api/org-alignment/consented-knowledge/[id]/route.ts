import { NextRequest } from 'next/server';
import { authorizeOrgKnowledgeOwner, orgKnowledgeJson } from '@/lib/orgAlignment/consentedKnowledgeAuth';
import { isUuid } from '@/lib/server/companyAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';
import { ConsentedOrgKnowledgeInputSchema } from '@/lib/orgAlignment/consentedKnowledge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!isUuid(id) || !body) return orgKnowledgeJson({ error: 'invalid_input' }, 400);
  if (body.action === 'replace_content') {
    const { action: _action, ...contentBody } = body;
    const parsed = ConsentedOrgKnowledgeInputSchema.safeParse(contentBody);
    if (!parsed.success) return orgKnowledgeJson({ error: 'invalid_input', fields: parsed.error.issues.map((issue) => issue.path.join('.')) }, 400);
    const input = parsed.data;
    const access = await authorizeOrgKnowledgeOwner(req, input.companyId);
    if ('response' in access) return access.response;
    const expiresAt = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 366 * 86400000) return orgKnowledgeJson({ error: 'invalid_expiry' }, 400);
    const { data: current, error: readError } = await access.admin.from('org_alignment_consented_ai_knowledge')
      .select('source_case_id, content_version').eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId).maybeSingle();
    if (readError) return orgKnowledgeJson({ error: 'read_failed' }, 503);
    if (!current || input.sourceCaseId !== current.source_case_id) return orgKnowledgeJson({ error: 'not_found' }, 404);
    const now = new Date().toISOString();
    const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      title: input.title, summary: input.summary, structured_content: input.structuredContent,
      confirmed_content: `${input.title}\n${input.summary}`.slice(0, 4000),
      content_version: current.content_version + 1, audience_roles: input.audienceRoles, expires_at: input.expiresAt,
      share_consent_at: now, ai_reuse_consent_at: input.aiReuseConsent ? now : null,
      approval_status: 'pending_review', approved_by: null, approved_at: null,
      revoked_by: null, revoked_at: null, updated_at: now,
    }).eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId)
      .eq('source_case_id', input.sourceCaseId).eq('content_version', current.content_version).select('id').maybeSingle();
    if (error) return orgKnowledgeJson({ error: 'content_update_failed' }, 503);
    if (!data) return orgKnowledgeJson({ error: 'content_changed_retry' }, 409);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_REVISED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id, metadata: { contentVersion: current.content_version + 1, aiReuseConsent: input.aiReuseConsent } });
    return orgKnowledgeJson({ ok: true, contentVersion: current.content_version + 1, approvalStatus: 'pending_review' });
  }
  const access = await authorizeOrgKnowledgeOwner(req, body.companyId);
  if ('response' in access) return access.response;
  const { data: current, error: readError } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .select('id, approval_status, ai_reuse_consent_at, expires_at')
    .eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId).maybeSingle();
  if (readError) return orgKnowledgeJson({ error: 'read_failed' }, 503);
  if (!current) return orgKnowledgeJson({ error: 'not_found' }, 404);

  if (body.action === 'withdraw_ai_reuse') {
    if (!current.ai_reuse_consent_at) return orgKnowledgeJson({ error: 'consent_already_withdrawn' }, 409);
    const { error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      ai_reuse_consent_at: null, updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId);
    if (error) return orgKnowledgeJson({ error: 'consent_update_failed' }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_REUSE_WITHDRAWN', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
    return orgKnowledgeJson({ ok: true, aiReuseConsent: false });
  }

  if (body.action === 'enable_ai_reuse') {
    if (current.approval_status === 'revoked' || current.approval_status === 'rejected') return orgKnowledgeJson({ error: 'new_contribution_required' }, 409);
    if (Date.parse(current.expires_at) <= Date.now()) return orgKnowledgeJson({ error: 'expired' }, 409);
    if (current.ai_reuse_consent_at) return orgKnowledgeJson({ error: 'consent_already_active' }, 409);
    const { error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      ai_reuse_consent_at: new Date().toISOString(), approval_status: 'pending_review',
      approved_by: null, approved_at: null, updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId);
    if (error) return orgKnowledgeJson({ error: 'consent_update_failed' }, 503);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_REUSE_CONSENTED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
    return orgKnowledgeJson({ ok: true, aiReuseConsent: true, approvalStatus: 'pending_review' });
  }

  return orgKnowledgeJson({ error: 'invalid_action' }, 400);
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return orgKnowledgeJson({ error: 'invalid_input' }, 400);
  const access = await authorizeOrgKnowledgeOwner(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .delete().eq('id', id).eq('company_id', access.companyId).eq('owner_user_id', access.userId).select('id').maybeSingle();
  if (error) return orgKnowledgeJson({ error: 'delete_failed' }, 503);
  if (!data) return orgKnowledgeJson({ error: 'not_found' }, 404);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_DELETED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
  return orgKnowledgeJson({ ok: true, deleted: true });
}
