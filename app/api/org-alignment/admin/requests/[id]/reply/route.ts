// POST /api/org-alignment/admin/requests/[id]/reply
// 管理者が本人へ返す文章を保存し、必要なら依頼を完了にする（返答と状態を同じ処理で保存する）

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { mapRequestRpcError } from '@/utils/supabase/org-alignment-requests-server';

const MAX_REPLY_LENGTH = 2000;

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { id: requestId } = await context.params;
    const admin = getSupabaseAdmin();

    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as { body?: unknown; complete?: unknown } | null;
    const text = typeof body?.body === 'string' ? body.body : '';
    if (!text.trim() || text.length > MAX_REPLY_LENGTH) {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }

    const { data, error } = await admin.rpc('org_alignment_request_reply', {
      p_actor: userId,
      p_request_id: requestId,
      p_body: text,
      p_complete: body?.complete === true,
    });

    if (error) {
      const mapped = mapRequestRpcError(error);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }

    return NextResponse.json({ ok: true, ...(data as Record<string, unknown>) }, { status: 200 });
  } catch (err: any) {
    console.error('[admin/requests/reply] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
