import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const uuid = z.string().uuid();

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json().catch(() => null);
  const parsed = z.object({ companyId: uuid, response: z.enum(['accepted', 'declined']) }).safeParse(body);
  if (!uuid.safeParse(params.id).success || !parsed.success) return NextResponse.json({ error: 'invalid_response' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!await requireMembership(admin, userId, parsed.data.companyId)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { error } = await admin.rpc('org_alignment_reply_topic_meeting', {
    p_company: parsed.data.companyId, p_actor: userId, p_meeting: params.id, p_response: parsed.data.response,
  });
  if (error?.code === '42501') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (error?.code === 'P0002') return NextResponse.json({ error: 'invitation_unavailable' }, { status: 404 });
  if (error) return NextResponse.json({ error: 'response_failed' }, { status: 503 });
  return NextResponse.json({ ok: true });
}
