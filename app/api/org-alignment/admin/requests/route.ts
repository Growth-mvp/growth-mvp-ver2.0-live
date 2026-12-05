// GET /api/org-alignment/admin/requests
// 管理者が会社のすり合わせ依頼を絞り込んで取得する。本人の識別子・相談本文の原文・管理者メモ以外の項目を返す

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { externalCreatorId, externalRequesterId } from '@/utils/supabase/org-alignment-visibility';
import {
  isRequestBucket,
  isRequestStatus,
  statusesForBucket,
} from '@/utils/supabase/org-alignment-request-handling';
import { loadMemberIdentities } from '@/utils/supabase/org-alignment-requests-server';
import { topicListTitle } from '@/lib/orgAlignment/topicPublication';

export async function GET(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();

    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const companyId = searchParams.get('companyId');
    const bucketParam = searchParams.get('bucket') || 'unhandled';
    const legacyStatus = searchParams.get('status');

    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    }

    const { data: membership } = await admin
      .from('company_members')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', userId)
      .maybeSingle();

    if (!membership || (membership as any).role !== 'admin') {
      return NextResponse.json({ error: 'not_admin' }, { status: 403 });
    }

    if (!isRequestBucket(bucketParam)) {
      return NextResponse.json({ error: 'invalid_bucket' }, { status: 400 });
    }
    const statuses: readonly string[] = legacyStatus && isRequestStatus(legacyStatus)
      ? [legacyStatus]
      : statusesForBucket(bucketParam);

    const { data: requests, error: fetchError } = await admin
      .from('org_alignment_requests')
      .select(`
        id,
        case_id,
        requested_by,
        requested_at,
        status,
        handled_by,
        handled_at,
        submitted_summary,
        requester_display_name,
        requester_department,
        admin_note,
        created_at,
        updated_at,
        org_alignment_topic_drafts(company_id, content, org_alignment_shared_topics(title, publication_state)),
        org_alignment_cases!inner(
          id,
          counterparty_type,
          visibility_mode,
          created_at,
          created_by
        )
      `)
      .eq('company_id', companyId)
      .in('status', statuses)
      .order('requested_at', { ascending: false });

    if (fetchError) {
      console.error('[admin/requests] Failed to fetch requests:', fetchError.code ?? 'unknown');
      return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
    }

    const rows = (requests || []) as any[];
    const requestIds = rows.map((row) => row.id as string);
    const messagesByRequest = new Map<string, Array<{ id: string; senderRole: string; body: string; createdAt: string }>>();
    if (requestIds.length > 0) {
      const { data: messages, error: messageError } = await admin
        .from('org_alignment_request_messages')
        .select('id, request_id, sender_role, body, created_at')
        .in('request_id', requestIds)
        .order('created_at', { ascending: true });
      if (messageError) {
        console.error('[admin/requests] Failed to fetch messages:', messageError.code ?? 'unknown');
        return NextResponse.json({ error: 'failed_to_fetch_requests' }, { status: 500 });
      }
      for (const m of messages ?? []) {
        const list = messagesByRequest.get(m.request_id) ?? [];
        list.push({ id: m.id, senderRole: m.sender_role, body: m.body, createdAt: m.created_at });
        messagesByRequest.set(m.request_id, list);
      }
    }

    // 氏名は、メンバー管理と同じ取得元（認証ユーザー）から取る。匿名の依頼者と、投稿者（匿名でない場合）だけを対象にする
    const identityIds: string[] = [];
    for (const row of rows) {
      const visibilityMode = row.org_alignment_cases?.visibility_mode;
      const requesterId = externalRequesterId(visibilityMode, row.requested_by);
      if (requesterId) identityIds.push(requesterId);
      const creatorId = row.org_alignment_cases?.created_by as string | null;
      if (visibilityMode !== 'anonymous' && creatorId) identityIds.push(creatorId);
    }
    const { data: adminMembers } = await admin
      .from('company_members')
      .select('user_id')
      .eq('company_id', companyId)
      .eq('role', 'admin');
    const adminIds = (adminMembers ?? []).map((row: any) => row.user_id as string);
    const identities = await loadMemberIdentities(admin, [...identityIds, ...adminIds]);
    const admins = adminIds.map((id) => ({ id, name: identities.get(id)?.name ?? null }));

    const enrichedRequests = rows.map((row) => {
      const caseData = row.org_alignment_cases;
      const visibilityMode = caseData.visibility_mode as string;
      const requesterId = externalRequesterId(visibilityMode, row.requested_by);
      const creatorId = caseData.created_by as string | null;
      const requester = requesterId ? identities.get(requesterId) : undefined;
      const poster = visibilityMode !== 'anonymous' && creatorId ? identities.get(creatorId) : undefined;
      const requesterName = visibilityMode === "named" ? row.requester_display_name ?? requester?.name ?? null : null;
      const joined = row.org_alignment_topic_drafts;
      const draft = Array.isArray(joined) ? joined[0] : joined;

      return {
        id: row.id,
        caseId: row.case_id,
        summary: row.submitted_summary ?? null,
        hasTopic: Boolean(draft?.company_id === companyId && draft.org_alignment_shared_topics && topicListTitle(draft)),
        requestedBy: requesterId,
        requesterName,
        requesterDepartment: visibilityMode === "named" ? (row.requester_department ?? null) : null,
        requestedAt: row.requested_at,
        status: row.status,
        handledBy: row.handled_by,
        handledAt: row.handled_at,
        adminNote: row.admin_note ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messages: messagesByRequest.get(row.id) ?? [],
        case: {
          id: caseData.id,
          counterpartyType: caseData.counterparty_type,
          visibilityMode,
          createdAt: caseData.created_at,
          createdBy: externalCreatorId(visibilityMode, creatorId),
          posterName: requesterName ?? poster?.name ?? null,
        },
      };
    });

    return NextResponse.json({ requests: enrichedRequests, admins }, { status: 200 });
  } catch (err: any) {
    console.error('[admin/requests] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}
