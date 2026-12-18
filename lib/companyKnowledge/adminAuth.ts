import 'server-only';
import { NextResponse } from 'next/server';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { assertCompanyAdmin, isUuid } from '@/lib/server/companyAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export async function authorizeCompanyKnowledgeAdmin(req: Request, companyIdValue: unknown) {
  if (!isUuid(companyIdValue)) return { response: NextResponse.json({ error: 'invalid_company' }, { status: 400 }) };
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return { response: NextResponse.json({ error: mfa.error }, { status: mfa.status }) };
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return { response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) };
  const access = await assertCompanyAdmin(admin, userId, companyIdValue);
  if (!access.ok) return { response: NextResponse.json({ error: access.error }, { status: access.status }) };
  return { admin, companyId: companyIdValue, userId };
}

export const knowledgeJson = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
