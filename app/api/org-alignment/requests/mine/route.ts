// GET /api/org-alignment/requests/mine?companyId=...
// 本人が出したすり合わせ依頼（匿名・氏名付きの両方）の状況と、管理者からの返答・追加確認の履歴を返す。管理者の担当・メモは返さない

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import {
  employeeStatusLabel,
  hasUnreadReply,
} from '@/utils/supabase/org-alignment-request-handling';

const REQUEST_SELECT =
  'id, company_id, case_id, status, requested_at, requester_read_at, org_alignment_cases!inner(situation_text, visibility_mode)';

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

    const { data: own, error: ownError } = await admin
      .from('org_alignment_requests')
      .select(REQUEST_SELECT)
      .eq('company_id', companyId)
      .eq('requested_by', userId);
    if (ownError) {
      console.error('[requests/mine] Failed to fetch own requests:', ownError.code ?? 'unknown');
      return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
    }

    const { data: links, error: linkError } = await admin
      .from('org_alignment_request_requesters')
      .select('request_id')
      .eq('user_id', userId);
    if (linkError) {
      console.error('[requests/mine] Failed to fetch protected requests:', linkError.code ?? 'unknown');
      return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
    }

    const linkedIds = (links ?? []).map((row: any) => row.request_id as string);
    let anonymous: any[] = [];
    if (linkedIds.length > 0) {
      const { data, error } = await admin
        .from('org_alignment_requests')
        .select(REQUEST_SELECT)
        .in('id', linkedIds)
        .eq('company_id', companyId);
      if (error) {
        console.error('[requests/mine] Failed to fetch linked requests:', error.code ?? 'unknown');
        return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
      }
      anonymous = data ?? [];
    }

    const merged = new Map<string, any>();
    for (const row of [...(own ?? []), ...anonymous]) merged.set(row.id, row);
    const requests = [...merged.values()];
    const requestIds = requests.map((row) => row.id as string);

    const messagesByRequest = new Map<string, Array<{ id: string; senderRole: string; body: string; createdAt: string }>>();
    if (requestIds.length > 0) {
      const { data: messages, error: messageError } = await admin
        .from('org_alignment_request_messages')
        .select('id, request_id, sender_role, body, created_at')
        .in('request_id', requestIds)
        .order('created_at', { ascending: true });
      if (messageError) {
        console.error('[requests/mine] Failed to fetch messages:', messageError.code ?? 'unknown');
        return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
      }
      for (const m of messages ?? []) {
        const list = messagesByRequest.get(m.request_id) ?? [];
        list.push({ id: m.id, senderRole: m.sender_role, body: m.body, createdAt: m.created_at });
        messagesByRequest.set(m.request_id, list);
      }
    }

    const items = requests
      .map((row) => {
        const messages = messagesByRequest.get(row.id) ?? [];
        const latestAdminMessageAt =
          messages.filter((m) => m.senderRole === 'admin').map((m) => m.createdAt).sort().pop() ?? null;
        return {
          id: row.id,
          caseId: row.case_id,
          situationText: row.org_alignment_cases?.situation_text ?? null,
          visibilityMode: row.org_alignment_cases?.visibility_mode ?? null,
          requestedAt: row.requested_at,
          status: row.status,
          statusLabel: employeeStatusLabel(row.status),
          hasUnreadReply: hasUnreadReply(latestAdminMessageAt, row.requester_read_at ?? null),
          messages,
        };
      })
      .sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : -1));

    return NextResponse.json({ requests: items }, { status: 200 });
  } catch (err: any) {
    console.error('[requests/mine] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
