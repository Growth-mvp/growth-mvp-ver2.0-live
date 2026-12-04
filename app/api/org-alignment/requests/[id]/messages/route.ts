// POST /api/org-alignment/requests/[id]/messages
// 依頼者本人が、管理者からの返答に対して追加確認を返信する（匿名でも本人の識別子は保存しない）

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { mapRequestRpcError } from '@/utils/supabase/org-alignment-requests-server';

const MAX_MESSAGE_LENGTH = 2000;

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

    const body = (await req.json().catch(() => null)) as { body?: unknown } | null;
    const text = typeof body?.body === 'string' ? body.body : '';
    if (!text.trim() || text.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }

    const { data, error } = await admin.rpc('org_alignment_request_post_message', {
      p_actor: userId,
      p_request_id: requestId,
      p_body: text,
    });

    if (error) {
      if (error.code === 'P0001' && error.message === 'request_resolved') {
        return NextResponse.json({ error: 'この依頼は完了しているため、追加の確認は送れません。' }, { status: 409 });
      }
      const mapped = mapRequestRpcError(error);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }

    return NextResponse.json({ ok: true, messageId: data }, { status: 201 });
  } catch (err: any) {
    console.error('[requests/messages] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
