// /app/api/org-alignment/admin/shared-topics/[id]/announcement/route.ts
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { isValidUUID } from '@/lib/utils/isValidUUID';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { checkPublicationText, insightPublicationIds, PublicationPrivacyError } from '@/utils/supabase/org-alignment-publication-privacy';

const ROUTE_TAG = 'app/api/org-alignment/admin/shared-topics/[id]/announcement';

function json(res: any, status = 200) {
  return new NextResponse(JSON.stringify(res), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-GROWTH-Route': ROUTE_TAG,
    },
  });
}

/**
 * PATCH /api/org-alignment/admin/shared-topics/[id]/announcement
 *
 * 共有トピックに告知文を追加・更新
 * 権限: admin のみ
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  console.log(`[HIT] ${ROUTE_TAG} PATCH`);

  try {
    const admin = getSupabaseAdmin();
    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return json({ error: 'unauthorized' }, 401);

    const topicId = params.id;
    if (!isValidUUID(topicId)) return json({ error: 'invalid_id' }, 400);

    const { data: topic, error: fetchError } = await admin
      .from('org_alignment_shared_topics')
      .select('id, company_id, source_alignment_insight_id, source_insight_key, publication_state, title, summary, recognition_gap, company_axis, alignment_result, next_actions')
      .eq('id', topicId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!topic) return json({ error: 'Topic not found' }, 404);

    const companyId = topic.company_id as string;
    const membership = await requireMembership(admin, userId, companyId);
    if (!membership || membership.role !== 'admin') {
      return json({ error: 'Access denied. Admin role required.' }, 403);
    }

    // リクエストボディを取得
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }

    const { announcementText } = body;

    // announcementText のバリデーション
    if (typeof announcementText !== 'string' || !announcementText.trim()) {
      return json({ error: 'announcementText must be a string' }, 400);
    }

    if (!topic.source_alignment_insight_id) {
      return json({ error: '元の論点を照合できません。全社論点の公開画面を確認してください。' }, 409);
    }
    try {
      const ids = await insightPublicationIds(admin, topic.source_alignment_insight_id, topic.source_insight_key ?? undefined);
      await checkPublicationText(admin, JSON.stringify([
        announcementText, topic.title, topic.summary, topic.recognition_gap,
        topic.company_axis, topic.alignment_result, topic.next_actions,
      ]), ids);
    } catch (failure) {
      if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 400);
      return json({ error: 'announcement_check_failed' }, 503);
    }

    // 告知を更新し、shared topic を published にする
    // 告知文が設定されたら、そのトピックは公開対象です
    const { data: updated, error: updateError } = await admin
      .from('org_alignment_shared_topics')
      .update({
        announcement_text: announcementText,
        announcement_updated_at: new Date().toISOString(),
        announcement_updated_by: userId,
        status: 'published',
        publication_state: 'published',
        visibility: 'company',
        published_at: new Date().toISOString(),
        published_by: userId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', topicId)
      .eq('company_id', companyId)
      .select('id');

    if (updateError) {
      throw updateError;
    }

    if (!updated || updated.length === 0) {
      return json({ error: 'Topic not found' }, 404);
    }

    console.log(`[${ROUTE_TAG}] Successfully updated announcement for topic ${topicId}`);

    return json({ success: true }, 200);
  } catch (err: any) {
    console.error(`[ERROR] ${ROUTE_TAG} PATCH:`, err);
    const message = err?.message || String(err);

    return json({ error: message }, 500);
  }
}
