import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { getOrgAlignmentTopicAccess, isPublishedOrgAlignmentTopic } from '@/lib/server/orgAlignmentRoomAuth';
import { PublicationPrivacyError } from '@/utils/supabase/org-alignment-publication-privacy';
import { checkTopicUpdatePublication } from '@/utils/supabase/org-alignment-topic-update-privacy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const uuid = z.string().uuid();
const payloadSchema = z.object({
  title: z.string().trim().min(1).max(160),
  decision: z.string().max(4000).default(''),
  unresolvedIssues: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
  nextSteps: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
  progress: z.string().max(4000).default(''),
  outcome: z.string().max(4000).default(''),
});
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!company.success || !uuid.safeParse(params.id).success) return json({ error: 'invalid_params' }, 400);
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return json({ error: 'unauthorized' }, 401);
  const access = await getOrgAlignmentTopicAccess(admin, userId, company.data, params.id);
  if (!access) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);

  let query = admin.from('org_alignment_topic_updates')
    .select('id, payload, approval_status, revision, published_at, created_at, updated_at')
    .eq('company_id', company.data).eq('topic_id', params.id)
    .order('created_at', { ascending: false });
  if (!access.isAdmin && !access.isOwner) query = query.eq('approval_status', 'published');
  const { data, error } = await query;
  if (error) return json({ error: 'updates_unavailable' }, 503);
  return json({ updates: data ?? [], canManage: access.isAdmin || access.isOwner, canApprove: access.isAdmin });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const company = uuid.safeParse(req.nextUrl.searchParams.get('companyId'));
  const body = await req.json().catch(() => null);
  const parsed = z.object({
    updateId: uuid.nullable().optional(), revision: z.number().int().nonnegative(),
    action: z.enum(['save', 'request_approval', 'publish', 'reject']),
    payload: payloadSchema,
    reviewed: z.boolean().optional(),
  }).safeParse(body);
  if (!company.success || !uuid.safeParse(params.id).success || !parsed.success) return json({ error: 'invalid_update' }, 400);
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, company.data, params.id);
  if (!access || (!access.isAdmin && !access.isOwner)) return json({ error: 'forbidden' }, 403);
  if (!isPublishedOrgAlignmentTopic(access.topic)) return json({ error: 'topic_unavailable' }, 404);
  if (['publish', 'reject'].includes(parsed.data.action) && !access.isAdmin) return json({ error: 'admin_required' }, 403);
  if (parsed.data.action === 'publish') {
    try {
      await checkTopicUpdatePublication(admin, company.data, params.id, JSON.stringify(parsed.data.payload));
    } catch (failure) {
      if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 400);
      return json({ error: 'publication_privacy_check_failed' }, 503);
    }
  }

  const { data, error } = await admin.rpc('org_alignment_save_topic_update', {
    p_company: company.data, p_actor: mfa.userId, p_topic: params.id,
    p_update: parsed.data.updateId ?? null, p_revision: parsed.data.revision,
    p_action: parsed.data.action, p_payload: parsed.data.payload,
    p_reviewed: parsed.data.reviewed === true,
  });
  if (error?.code === '42501') return json({ error: 'forbidden' }, 403);
  if (error?.code === 'PT409' || error?.code === '40001') return json({ error: 'update_changed' }, 409);
  if (error?.code === 'P0002') return json({ error: 'topic_unavailable' }, 404);
  if (error?.code === '22023') return json({ error: error.message === 'review_required' ? 'review_required' : 'invalid_update' }, 400);
  if (error) return json({ error: 'update_save_failed' }, 503);
  const saved = Array.isArray(data) ? data[0] : data;
  return json({ update: saved });
}
