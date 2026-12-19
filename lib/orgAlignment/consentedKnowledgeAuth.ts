import 'server-only';
import { NextResponse } from 'next/server';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { isUuid } from '@/lib/server/companyAdmin';

export async function authorizeOrgKnowledgeOwner(req: Request, companyId: unknown) {
  if (!isUuid(companyId)) return { response: NextResponse.json({ error: 'invalid_company' }, { status: 400 }) };
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return { response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) };
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership || membership.companyId !== companyId) return { response: NextResponse.json({ error: 'forbidden' }, { status: 403 }) };
  return { admin, userId, companyId, memberRole: membership.role };
}

export const orgKnowledgeJson = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
