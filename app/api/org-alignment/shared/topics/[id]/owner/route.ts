import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { getOrgAlignmentTopicAccess, isPublishedOrgAlignmentTopic } from '@/lib/server/orgAlignmentRoomAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const uuid = z.string().uuid();
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!company.success || !uuid.safeParse(params.id).success) return json({ error: 'invalid_params' }, 400);
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, company.data, params.id);
  if (!access?.isAdmin) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);

  const { data, error } = await admin.from('org_alignment_topic_owners').select('owner_user_id, assigned_at')
    .eq('company_id', company.data).eq('topic_id', params.id).maybeSingle();
  if (error) return json({ error: 'owner_lookup_failed' }, 503);
  return json({ ownerUserId: data?.owner_user_id ?? null, assignedAt: data?.assigned_at ?? null });
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  const body = await req.json().catch(() => null);
  const ownerUserId = body?.ownerUserId === null ? null : uuid.safeParse(body?.ownerUserId);
  if (!company.success || !uuid.safeParse(params.id).success || (ownerUserId !== null && !ownerUserId.success)) {
    return json({ error: 'invalid_params' }, 400);
  }
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, company.data, params.id);
  if (!access?.isAdmin) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);

  const { error } = await admin.rpc('org_alignment_assign_topic_owner', {
    p_company: company.data, p_actor: mfa.userId, p_topic: params.id,
    p_owner: ownerUserId === null ? null : ownerUserId.data,
  });
  if (error?.code === '42501') return json({ error: 'forbidden' }, 403);
  if (error?.code === '23514') return json({ error: 'owner_not_member' }, 400);
  if (error?.code === 'P0002') return json({ error: 'topic_unavailable' }, 404);
  if (error) return json({ error: 'owner_update_failed' }, 503);
  return json({ ok: true, ownerUserId: ownerUserId === null ? null : ownerUserId.data });
}
