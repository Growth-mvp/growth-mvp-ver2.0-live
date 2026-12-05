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
const meetingInput = z.object({
  meetingId: uuid.optional(),
  startsAt: z.string().datetime({ offset: true }),
  location: z.string().max(500).default(''),
  agenda: z.string().max(4000).default(''),
  inviteeUserIds: z.array(uuid).max(100).default([]),
});
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const companyId = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!companyId.success || !uuid.safeParse(params.id).success) return json({ error: 'invalid_params' }, 400);
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  const access = await getOrgAlignmentTopicAccess(admin, userId, companyId.data, params.id);
  if (!access) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);

  const { data: meetings, error } = await admin.from('org_alignment_topic_meetings')
    .select('id, starts_at, location, agenda, status, announced_at')
    .eq('company_id', companyId.data).eq('topic_id', params.id).eq('status', 'announced')
    .order('starts_at', { ascending: true });
  if (error) return json({ error: 'meetings_unavailable' }, 503);
  const result = meetings ?? [];
  if (!access.isAdmin && !access.isOwner) return json({ meetings: result, canManage: false, members: [] });

  const ids = result.map((meeting) => meeting.id);
  if (!ids.length) {
    const { data: memberships, error: memberError } = await admin.from('company_members')
      .select('user_id, role').eq('company_id', companyId.data);
    if (memberError) return json({ error: 'members_unavailable' }, 503);
    return json({ meetings: [], canManage: true, members: await decorateMembers(admin, memberships ?? []) });
  }
  const [{ data: invitees, error: inviteError }, { data: memberships, error: memberError }] = await Promise.all([
    admin.from('org_alignment_topic_meeting_invitees').select('meeting_id, user_id, response, invited_at')
      .eq('company_id', companyId.data).in('meeting_id', ids),
    admin.from('company_members').select('user_id, role').eq('company_id', companyId.data),
  ]);
  if (inviteError || memberError) return json({ error: 'participants_unavailable' }, 503);
  const decorated = await decorateMembers(admin, memberships ?? []);
  const memberById = new Map(decorated.map((member) => [member.userId, member]));
  const meetingsWithInvitees = result.map((meeting) => ({
    ...meeting,
    invitees: (invitees ?? []).filter((invite) => invite.meeting_id === meeting.id).map((invite) => ({
      ...invite,
      name: memberById.get(invite.user_id)?.name ?? null,
      email: memberById.get(invite.user_id)?.email ?? null,
    })),
  }));
  return json({ meetings: meetingsWithInvitees, canManage: true, members: decorated });
}

async function decorateMembers(admin: ReturnType<typeof getSupabaseAdmin>, memberships: Array<{ user_id: string; role?: string }>) {
  const { data: usersData } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const usersById = new Map((usersData?.users ?? []).map((user) => [user.id, {
    name: (user.user_metadata?.name as string | undefined) ?? (user.user_metadata?.full_name as string | undefined) ?? null,
    email: user.email ?? null,
  }]));
  return memberships.map((member) => ({
    userId: member.user_id,
    role: member.role ?? 'member',
    name: usersById.get(member.user_id)?.name ?? null,
    email: usersById.get(member.user_id)?.email ?? null,
  }));
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const companyId = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  const parsed = meetingInput.safeParse(await req.json().catch(() => null));
  if (!companyId.success || !uuid.safeParse(params.id).success || !parsed.success) return json({ error: 'invalid_meeting' }, 400);
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, companyId.data, params.id);
  if (!access || (!access.isAdmin && !access.isOwner)) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);

  const body = parsed.data;
  const { data, error } = await admin.rpc('org_alignment_save_topic_meeting', {
    p_company: companyId.data, p_actor: mfa.userId, p_topic: params.id,
    p_meeting: body.meetingId ?? null, p_starts_at: body.startsAt,
    p_location: body.location, p_agenda: body.agenda, p_invitees: [...new Set(body.inviteeUserIds)],
  });
  if (error?.code === '42501') return json({ error: 'forbidden' }, 403);
  if (error?.code === '23514') return json({ error: 'invitee_not_member' }, 400);
  if (error?.code === 'P0002') return json({ error: 'meeting_or_topic_unavailable' }, 404);
  if (error) return json({ error: 'meeting_save_failed' }, 503);
  return json({ ok: true, meetingId: data }, body.meetingId ? 200 : 201);
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const companyId = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  const body = await req.json().catch(() => null);
  const meetingId = uuid.safeParse(body?.meetingId);
  if (!companyId.success || !uuid.safeParse(params.id).success || !meetingId.success || body?.action !== 'cancel') {
    return json({ error: 'invalid_meeting' }, 400);
  }
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, companyId.data, params.id);
  if (!access || (!access.isAdmin && !access.isOwner)) return json({ error: 'forbidden' }, 403);
  const { error } = await admin.rpc('org_alignment_cancel_topic_meeting', {
    p_company: companyId.data, p_actor: mfa.userId, p_topic: params.id, p_meeting: meetingId.data,
  });
  if (error?.code === '42501') return json({ error: 'forbidden' }, 403);
  if (error?.code === 'P0002') return json({ error: 'meeting_unavailable' }, 404);
  if (error) return json({ error: 'meeting_cancel_failed' }, 503);
  return json({ ok: true });
}
