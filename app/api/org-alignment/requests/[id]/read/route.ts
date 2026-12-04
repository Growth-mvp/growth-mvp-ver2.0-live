// POST /api/org-alignment/requests/[id]/read
// 依頼者本人が履歴を開いたことを記録する（管理者からの返答を既読にする）

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { mapRequestRpcError } from '@/utils/supabase/org-alignment-requests-server';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { id: requestId } = await context.params;
    const admin = getSupabaseAdmin();

    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const { data, error } = await admin.rpc('org_alignment_request_mark_read', {
      p_actor: userId,
      p_request_id: requestId,
    });

    if (error) {
      const mapped = mapRequestRpcError(error);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }

    return NextResponse.json({ ok: true, readAt: data }, { status: 200 });
  } catch (err: any) {
    console.error('[requests/read] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
