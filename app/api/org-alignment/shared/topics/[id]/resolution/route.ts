import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { getOrgAlignmentTopicAccess, isPublishedOrgAlignmentTopic } from '@/lib/server/orgAlignmentRoomAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const companyId = z.string().uuid().safeParse(req.nextUrl.searchParams.get('companyId'));
  const body = await req.json().catch(() => null);
  if (!companyId.success || !z.string().uuid().safeParse(params.id).success || body?.action !== 'close') {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
  const access = await getOrgAlignmentTopicAccess(admin, mfa.userId, companyId.data, params.id);
  if (!access?.isAdmin) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (!isPublishedOrgAlignmentTopic(access.topic)) return NextResponse.json({ error: 'topic_unavailable' }, { status: 404 });
  const { error } = await admin.rpc('org_alignment_close_topic', {
    p_company: companyId.data, p_actor: mfa.userId, p_topic: params.id,
  });
  if (error?.code === '42501') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (error?.code === 'P0002') return NextResponse.json({ error: 'topic_unavailable' }, { status: 404 });
  if (error) return NextResponse.json({ error: 'close_failed' }, { status: 503 });
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
