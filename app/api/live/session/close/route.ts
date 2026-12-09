import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { settleLiveSession } from '@/lib/server/gptLiveQuota';
import { logAuditEvent } from '@/lib/server/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestSchema = z.object({ reservationId: z.string().uuid() });

export async function POST(request: Request) {
  const userId = await getAuthUserIdFromBearer(getSupabaseAdmin(), request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });

  const result = await settleLiveSession({ reservationId: parsed.data.reservationId, userId });
  if (result.settled) {
    await logAuditEvent({
      companyId: result.companyId,
      actorUserId: userId,
      action: 'GPT_LIVE_SESSION_END',
      metadata: { reservationId: parsed.data.reservationId, seconds: result.seconds },
    });
  }
  return NextResponse.json({ ok: true, settled: result.settled }, { headers: { 'Cache-Control': 'no-store' } });
}
