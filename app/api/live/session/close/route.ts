import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { recordLiveSessionEnd } from '@/lib/server/gptLiveQuota';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestSchema = z.object({ reservationId: z.string().uuid() });

export async function POST(request: Request) {
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });

  const { companyId } = await recordLiveSessionEnd(admin, { reservationId: parsed.data.reservationId, userId });
  if (companyId) {
    await logAuditEvent({
      companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_END',
      metadata: { reservationId: parsed.data.reservationId },
    });
  }
  return NextResponse.json({ ok: true, recorded: companyId !== null }, { headers: { 'Cache-Control': 'no-store' } });
}
