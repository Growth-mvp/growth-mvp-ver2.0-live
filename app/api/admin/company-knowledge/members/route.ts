import { NextRequest } from 'next/server';
import { authorizeCompanyKnowledgeAdmin, knowledgeJson } from '@/lib/companyKnowledge/adminAuth';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const access = await authorizeCompanyKnowledgeAdmin(req, req.nextUrl.searchParams.get('companyId'));
  if ('response' in access) return access.response;
  const { data: members, error: membersError } = await access.admin.from('company_members')
    .select('user_id, role').eq('company_id', access.companyId);
  if (membersError) return knowledgeJson({ error: 'members_read_failed' }, 503);
  const userIds = (members ?? []).map((member) => member.user_id);
  const { data: profiles, error: profilesError } = userIds.length
    ? await access.admin.from('user_company_profiles')
      .select('user_id, job_title, grade_label, knowledge_target_verified_at')
      .eq('company_id', access.companyId).in('user_id', userIds)
    : { data: [], error: null };
  if (profilesError) return knowledgeJson({ error: 'targets_read_failed' }, 503);
  const byUser = new Map((profiles ?? []).map((profile) => [profile.user_id, profile]));
  return knowledgeJson({ members: (members ?? []).map((member) => ({
    userId: member.user_id, role: member.role, ...(byUser.get(member.user_id) ?? {}),
  })) });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !UUID.test(String(body.userId ?? '')) || body.sourceConfirmed !== true) {
    return knowledgeJson({ error: 'invalid_payload' }, 400);
  }
  const title = typeof body.jobTitle === 'string' ? body.jobTitle.trim() : '';
  const grade = typeof body.gradeLabel === 'string' ? body.gradeLabel.trim() : '';
  if (title.length > 100 || grade.length > 80 || (!title && !grade)) return knowledgeJson({ error: 'invalid_target' }, 400);
  const access = await authorizeCompanyKnowledgeAdmin(req, body.companyId);
  if ('response' in access) return access.response;
  const userId = String(body.userId);
  const { data: member, error: memberError } = await access.admin.from('company_members').select('user_id')
    .eq('company_id', access.companyId).eq('user_id', userId).maybeSingle();
  if (memberError) return knowledgeJson({ error: 'member_read_failed' }, 503);
  if (!member) return knowledgeJson({ error: 'member_not_found' }, 404);

  const { data: profile, error: profileError } = await access.admin.from('user_company_profiles')
    .select('user_id').eq('company_id', access.companyId).eq('user_id', userId).maybeSingle();
  if (profileError) return knowledgeJson({ error: 'profile_read_failed' }, 503);
  const values = {
    job_title: title || null,
    grade_label: grade || null,
    knowledge_target_verified_at: new Date().toISOString(),
    knowledge_target_verified_by: access.userId,
    updated_at: new Date().toISOString(),
  };
  const result = profile
    ? await access.admin.from('user_company_profiles').update(values).eq('company_id', access.companyId).eq('user_id', userId)
    : await access.admin.from('user_company_profiles').insert({
      company_id: access.companyId, user_id: userId, position_category: 'other', consulting_style: 'auto', ...values,
    });
  if (result.error) return knowledgeJson({ error: 'target_save_failed' }, 503);
  await logAuditEvent({ companyId: access.companyId, actorUserId: access.userId, action: 'COMPANY_KNOWLEDGE_TARGET_VERIFIED', targetType: 'company_member', targetId: userId });
  return knowledgeJson({ ok: true });
}
