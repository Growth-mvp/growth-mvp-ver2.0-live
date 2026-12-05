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

async function authorize(admin: ReturnType<typeof getSupabaseAdmin>, req: NextRequest, meetingId: string) {
  const companyId = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!companyId.success || !uuid.safeParse(meetingId).success) return { error: json({ error: 'invalid_params' }, 400) };
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return { error: json({ error: 'unauthorized' }, 401) };
  const { data: meeting, error } = await admin.from('org_alignment_topic_meetings')
    .select('id, topic_id, company_id').eq('id', meetingId).eq('company_id', companyId.data).maybeSingle();
  if (error || !meeting) return { error: json({ error: 'meeting_unavailable' }, 404) };
  const access = await getOrgAlignmentTopicAccess(admin, userId, companyId.data, meeting.topic_id);
  if (!access || (!access.isAdmin && !access.isOwner)) return { error: json({ error: 'forbidden' }, 403) };
  if (!isPublishedOrgAlignmentTopic(access.topic)) return { error: json({ error: 'topic_unavailable' }, 404) };
  return { companyId: companyId.data, userId, topicId: meeting.topic_id };
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const auth = await authorize(admin, req, params.id);
  if ('error' in auth) return auth.error;
  const { data, error } = await admin.from('org_alignment_topic_meeting_private_notes')
    .select('notes, updated_at').eq('company_id', auth.companyId).eq('meeting_id', params.id).maybeSingle();
  if (error) return json({ error: 'notes_unavailable' }, 503);
  return json({ notes: data?.notes ?? '', updatedAt: data?.updated_at ?? null });
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const parsed = z.object({ notes: z.string().max(50000) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: 'invalid_notes' }, 400);
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const auth = await authorize(admin, req, params.id);
  if ('error' in auth) return auth.error;
  const { error } = await admin.rpc('org_alignment_save_meeting_private_notes', {
    p_company: auth.companyId, p_actor: mfa.userId, p_topic: auth.topicId, p_meeting: params.id, p_notes: parsed.data.notes,
  });
  if (error?.code === '42501') return json({ error: 'forbidden' }, 403);
  if (error) return json({ error: 'notes_save_failed' }, 503);
  return json({ ok: true });
}
