import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const companyId = z.string().uuid().safeParse(req.nextUrl.searchParams.get('companyId'));
  if (!companyId.success) return NextResponse.json({ error: 'invalid_company' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const membership = await requireMembership(admin, userId, companyId.data);
  if (!membership) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  return NextResponse.json({ companyId: membership.companyId, role: membership.role }, { headers: { 'Cache-Control': 'no-store' } });
}
