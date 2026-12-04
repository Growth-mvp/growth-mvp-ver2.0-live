// GET /api/org-alignment/admin/requests
// 管理者が未対応のすり合わせ依頼を取得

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

export async function GET(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();

    // 認証確認
    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    // クエリパラメータ
    const searchParams = req.nextUrl.searchParams;
    const companyId = searchParams.get('companyId');
    const bucketParam = searchParams.get('bucket') || 'unhandled';
    const legacyStatus = searchParams.get('status');

    if (!companyId) {
      return NextResponse.json(
        { error: 'companyId is required' },
        { status: 400 }
      );
    }

    // ユーザーがこの会社の admin か確認
    const { data: membership, error: memberError } = await admin
      .from('company_members')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', userId)
      .single();

    if (memberError || !membership || (membership as any).role !== 'admin') {
      console.warn('[admin/requests] Not admin:', {
        userId,
        companyId,
        role: (membership as any)?.role,
      });
      return NextResponse.json({ error: 'not_admin' }, { status: 403 });
    }

    // 未対応のすり合わせ依頼を取得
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
        admin_note,
        created_at,
        updated_at,
        org_alignment_cases!inner(
          id,
          situation_text,
          counterparty_type,
          counterparty_detail,
          visibility_mode,
          created_at,
          created_by
        )
      `)
      .eq('company_id', companyId)
      .in('status', statuses)
      .order('requested_at', { ascending: false });

    if (fetchError) {
      console.error('[admin/requests] Failed to fetch requests:', fetchError);
      return NextResponse.json(
        { error: 'failed_to_fetch_requests' },
        { status: 500 }
      );
    }

    const requestIds = (requests || []).map((row: any) => row.id as string);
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

    // ユーザー情報を取得（visibility_mode に応じて投稿者情報を出し分け）
    const enrichedRequests = await Promise.all(
      (requests || []).map(async (req: any) => {
        const caseData = req.org_alignment_cases;
        const visibilityMode = caseData.visibility_mode;

        const requesterId = externalRequesterId(visibilityMode, req.requested_by);
        let requesterName: string | null = null;
        let requesterEmail: string | null = null;
        let posterName: string | null = null;
        let posterEmail: string | null = null;

        // 依頼者情報（匿名の依頼では、本人を特定できる情報を取らない・返さない）
        if (requesterId) {
          const { data: requester, error: requesterError } = await admin
            .from('profiles')
            .select('full_name, email')
            .eq('id', requesterId)
            .single();

          if (!requesterError && requester) {
            requesterName = (requester as any).full_name || null;
            requesterEmail = (requester as any).email || null;
          }
        }

        // 投稿者情報（visibility_mode に応じて）
        if (visibilityMode !== 'anonymous' && caseData.created_by) {
          const { data: poster, error: posterError } = await admin
            .from('profiles')
            .select('full_name, email')
            .eq('id', caseData.created_by)
            .single();

          if (!posterError && poster) {
            posterName = (poster as any).full_name || null;
            posterEmail = (poster as any).email || null;
          }
        }

        return {
          id: req.id,
          caseId: req.case_id,
          requestedBy: requesterId,
          requesterName,
          requesterEmail,
          requestedAt: req.requested_at,
          status: req.status,
          handledBy: req.handled_by,
          handledAt: req.handled_at,
          adminNote: req.admin_note,
          createdAt: req.created_at,
          updatedAt: req.updated_at,
          messages: messagesByRequest.get(req.id) ?? [],
          // ケース情報
          case: {
            id: caseData.id,
            situationText: caseData.situation_text,
            counterpartyType: caseData.counterparty_type,
            counterpartyDetail: caseData.counterparty_detail,
            visibilityMode: caseData.visibility_mode,
            createdAt: caseData.created_at,
            createdBy: externalCreatorId(caseData.visibility_mode, caseData.created_by),
            posterName,
            posterEmail,
          },
        };
      })
    );

    console.log('[admin/requests] Fetched requests:', {
      companyId,
      count: enrichedRequests.length,
      statuses,
    });

    return NextResponse.json({ requests: enrichedRequests }, { status: 200 });
  } catch (err: any) {
    console.error('[admin/requests] Exception:', err);
    return NextResponse.json(
      { error: 'internal_server_error' },
      { status: 500 }
    );
  }
}
