// GET /api/org-alignment/requests/identity?companyId=...
// 氏名付きで届けるときに、管理者の画面に表示される氏名（メンバー管理と同じ取得元）を本人に見せる。

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { loadMemberIdentities } from '@/utils/supabase/org-alignment-requests-server';

export async function GET(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();

    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const companyId = req.nextUrl.searchParams.get('companyId');
    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    }

    const { data: membership } = await admin
      .from('company_members')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!membership) {
      return NextResponse.json({ error: 'not_a_member' }, { status: 403 });
    }

    const identities = await loadMemberIdentities(admin, [userId]);
    return NextResponse.json({ name: identities.get(userId)?.name ?? null }, { status: 200 });
  } catch (err: any) {
    console.error('[requests/identity] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
