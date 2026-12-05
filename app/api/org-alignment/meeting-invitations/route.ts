import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getPublishedSharedTopics } from '@/utils/supabase/org-alignment-shared-topics-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const uuid = z.string().uuid();
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Only the signed-in member's own invitation rows are returned. */
export async function GET(req: NextRequest) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!company.success) return json({ error: 'invalid_company' }, 400);
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  if (!await requireMembership(admin, userId, company.data)) return json({ error: 'forbidden' }, 403);

  const { data: invitations, error } = await admin.from('org_alignment_topic_meeting_invitees')
    .select('meeting_id, response, invited_at').eq('company_id', company.data).eq('user_id', userId)
    .eq('response', 'pending');
  if (error) return json({ error: 'invitations_unavailable' }, 503);
  const ids = (invitations ?? []).map((row) => row.meeting_id);
  if (!ids.length) return json({ invitations: [] });

  const { data: meetings, error: meetingError } = await admin.from('org_alignment_topic_meetings')
    .select('id, topic_id, starts_at, location, agenda')
    .eq('company_id', company.data).eq('status', 'announced').in('id', ids);
  if (meetingError) return json({ error: 'invitations_unavailable' }, 503);
  const topicIds = [...new Set((meetings ?? []).map((meeting) => meeting.topic_id))];
  const topics = await getPublishedSharedTopics(admin, company.data);
  const titles = new Map(topics.filter((topic) => topicIds.includes(topic.id)).map((topic) => [topic.id, topic.title]));
  const dates = new Map((invitations ?? []).map((row) => [row.meeting_id, row.invited_at]));
  return json({ invitations: (meetings ?? []).map((meeting) => ({
    meetingId: meeting.id, topicId: meeting.topic_id, topicTitle: titles.get(meeting.topic_id) ?? '全社すり合わせテーマ',
    startsAt: meeting.starts_at, location: meeting.location, agenda: meeting.agenda, invitedAt: dates.get(meeting.id),
  })) });
}
