// PATCH /api/org-alignment/admin/requests/[id]
// 管理者が依頼の担当・管理者メモ・状態を更新する（本人へ返す文章は /reply で保存する）

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { externalRequesterId } from '@/utils/supabase/org-alignment-visibility';
import { isRequestStatus } from '@/utils/supabase/org-alignment-request-handling';
import { mapRequestRpcError } from '@/utils/supabase/org-alignment-requests-server';

const MAX_MEMO_LENGTH = 4000;

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const { id: requestId } = await context.params;
    const admin = getSupabaseAdmin();

    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as
      | { action?: unknown; status?: unknown; adminNote?: unknown }
      | null;

    const { data: request, error: fetchError } = await admin
      .from('org_alignment_requests')
      .select('id, company_id')
      .eq('id', requestId)
      .single();
    if (fetchError || !request) {
      return NextResponse.json({ error: 'request_not_found' }, { status: 404 });
    }

    const companyId = (request as any).company_id as string;
    const { data: membership } = await admin
      .from('company_members')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', userId)
      .maybeSingle();
    if (!membership || (membership as any).role !== 'admin') {
      return NextResponse.json({ error: 'not_admin' }, { status: 403 });
    }

    if (body?.action === 'assign') {
      const assigneeId = typeof (body as { assigneeId?: unknown }).assigneeId === 'string'
        ? ((body as { assigneeId: string }).assigneeId)
        : userId;
      const { data, error } = await admin.rpc('org_alignment_request_assign', {
        p_actor: userId,
        p_request_id: requestId,
        p_assignee: assigneeId,
      });
      if (error) {
        const mapped = mapRequestRpcError(error);
        return NextResponse.json({ error: mapped.error }, { status: mapped.status });
      }
      return NextResponse.json({ ok: true, ...(data as Record<string, unknown>) }, { status: 200 });
    }

    if (typeof body?.adminNote === 'string' && body.status === undefined) {
      const note = body.adminNote;
      if (note.length > MAX_MEMO_LENGTH) {
        return NextResponse.json({ error: 'invalid_memo' }, { status: 400 });
      }
      const { error: memoError } = await admin
        .from('org_alignment_requests')
        .update({ admin_note: note.trim() || null, updated_at: new Date().toISOString() })
        .eq('id', requestId);
      if (memoError) {
        console.error('[admin/requests/[id]] Failed to save memo:', memoError.code ?? 'unknown');
        return NextResponse.json({ error: 'failed_to_update_request' }, { status: 500 });
      }
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (typeof body?.status !== 'string' || !isRequestStatus(body.status)) {
      return NextResponse.json({ error: 'invalid_status' }, { status: 400 });
    }

    const { data: updated, error: updateError } = await admin
      .from('org_alignment_requests')
      .update({
        status: body.status,
        handled_by: userId,
        handled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', requestId)
      .select('*, org_alignment_cases(visibility_mode)')
      .single();

    if (updateError) {
      console.error('[admin/requests/[id]] Failed to update request:', updateError.code ?? 'unknown');
      return NextResponse.json({ error: 'failed_to_update_request' }, { status: 500 });
    }

    const { org_alignment_cases: caseRef, ...row } = updated as typeof updated & {
      org_alignment_cases?: { visibility_mode?: string | null } | null;
    };
    return NextResponse.json(
      {
        ok: true,
        request: { ...row, requested_by: externalRequesterId(caseRef?.visibility_mode, row.requested_by) },
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('[admin/requests/[id]] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
