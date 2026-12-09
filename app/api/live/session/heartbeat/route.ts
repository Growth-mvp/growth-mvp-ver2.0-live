import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { extendLiveHeartbeat } from '@/lib/server/gptLiveQuota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 10;

const requestSchema = z.object({ reservationId: z.string().uuid() });

export async function POST(request: Request) {
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });

  const extended = await extendLiveHeartbeat(admin, { reservationId: parsed.data.reservationId, userId });
  return NextResponse.json({ ok: extended }, { status: extended ? 200 : 404, headers: { 'Cache-Control': 'no-store' } });
}
