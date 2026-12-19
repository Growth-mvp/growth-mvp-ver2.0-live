import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { isUuid } from '@/lib/server/companyAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!isUuid(id) || !body) return knowledgeJson({ error: 'invalid_input' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, body.companyId);
  if ('response' in access) return access.response;
  const { data: item, error: readError } = await access.admin.from('org_alignment_consented_ai_knowledge')
    .select('id, content_version, approval_status, share_consent_at, ai_reuse_consent_at, expires_at, revoked_at')
    .eq('id', id).eq('company_id', access.companyId).maybeSingle();
  if (readError) return knowledgeJson({ error: 'review_read_failed' }, 503);
  if (!item) return knowledgeJson({ error: 'not_found' }, 404);
  if (!Number.isInteger(body.contentVersion) || body.contentVersion !== item.content_version) {
    return knowledgeJson({ error: 'review_changed_reload' }, 409);
  }
  if (typeof body.reviewedAiReuseConsentAt !== 'string' || body.reviewedAiReuseConsentAt !== item.ai_reuse_consent_at) {
    return knowledgeJson({ error: 'review_changed_reload' }, 409);
  }

  if (body.action === 'approve') {
    const checks = body.reviewChecklist as Record<string, unknown> | undefined;
    const requiredChecks = ['noPersonalIdentifiers', 'noThirdPartySensitive', 'noAbuse', 'appropriateUse', 'factsAndHypothesesSeparated'];
    if (!checks || requiredChecks.some((key) => checks[key] !== true)) return knowledgeJson({ error: 'review_confirmation_required' }, 400);
    if (item.approval_status !== 'pending_review' || !item.share_consent_at || !item.ai_reuse_consent_at || Date.parse(item.expires_at) <= Date.now()) {
      return knowledgeJson({ error: 'review_changed_reload' }, 409);
    }
    const { data: approved, error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      approval_status: 'approved', approved_by: access.userId, approved_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'pending_review')
      .eq('content_version', body.contentVersion).eq('ai_reuse_consent_at', item.ai_reuse_consent_at)
      .is('revoked_at', null).select('id').maybeSingle();
    if (error) return knowledgeJson({ error: 'approve_failed' }, 503);
    if (!approved) return knowledgeJson({ error: 'review_changed_reload' }, 409);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_APPROVED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'approved' });
  }

  if (body.action === 'reject') {
    if (item.approval_status !== 'pending_review') return knowledgeJson({ error: 'review_changed_reload' }, 409);
    const { data: rejected, error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      approval_status: 'rejected', updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'pending_review')
      .eq('content_version', body.contentVersion).eq('ai_reuse_consent_at', item.ai_reuse_consent_at).select('id').maybeSingle();
    if (error) return knowledgeJson({ error: 'reject_failed' }, 503);
    if (!rejected) return knowledgeJson({ error: 'review_changed_reload' }, 409);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_REJECTED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'rejected' });
  }

  if (body.action === 'revoke') {
    if (item.approval_status !== 'approved') return knowledgeJson({ error: 'review_changed_reload' }, 409);
    const { data, error } = await access.admin.from('org_alignment_consented_ai_knowledge').update({
      approval_status: 'revoked', ai_reuse_consent_at: null, revoked_by: access.userId,
      revoked_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', id).eq('company_id', access.companyId).eq('approval_status', 'approved')
      .eq('content_version', body.contentVersion).eq('ai_reuse_consent_at', item.ai_reuse_consent_at).is('revoked_at', null).select('id').maybeSingle();
    if (error) return knowledgeJson({ error: 'revoke_failed' }, 503);
    if (!data) return knowledgeJson({ error: 'review_changed_reload' }, 409);
    await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'ORG_ALIGNMENT_AI_KNOWLEDGE_REVOKED', targetType: 'org_alignment_consented_ai_knowledge', targetId: id });
    return knowledgeJson({ ok: true, approvalStatus: 'revoked' });
  }

  return knowledgeJson({ error: 'invalid_action' }, 400);
}
