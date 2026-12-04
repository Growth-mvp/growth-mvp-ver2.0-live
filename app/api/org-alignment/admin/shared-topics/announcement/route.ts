// /app/api/org-alignment/admin/shared-topics/announcement/route.ts
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import {
  getLatestOrgAlignmentInsight,
  generateInsightKey,
} from '@/utils/supabase/org-alignment-server';
import {
  createSharedTopicDraft,
  checkExistingDraft,
} from '@/utils/supabase/org-alignment-shared-topics-server';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { checkPublicationText, insightPublicationIds, PublicationPrivacyError } from '@/utils/supabase/org-alignment-publication-privacy';

const ROUTE_TAG = 'app/api/org-alignment/admin/shared-topics/announcement';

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
 * PATCH /api/org-alignment/admin/shared-topics/announcement
 *
 * insightId と insightIndex から shared topic を検索・作成し、告知文を設定
 * 権限: admin のみ
 */
export async function PATCH(req: NextRequest) {
  console.log(`[HIT] ${ROUTE_TAG} PATCH`);

  try {
    const admin = getSupabaseAdmin();
    const mfa = await requireAdminMfa(admin, req);
    if (!mfa.ok) return NextResponse.json({ error: mfa.error }, { status: mfa.status });
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return json({ error: 'unauthorized' }, 401);

    const membership = await requireMembership(admin, userId);
    if (!membership) return json({ error: 'forbidden' }, 403);

    // admin ロール必須
    if (membership.role !== 'admin') {
      return json({ error: 'Access denied. Admin role required.' }, 403);
    }

    const companyId = membership.companyId;

    // リクエストボディを取得
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }

    const { insightId, insightIndex, announcementText } = body;

    // バリデーション
    if (typeof insightId !== 'string' || !insightId) {
      return json({ error: 'insightId must be a non-empty string' }, 400);
    }

    if (typeof insightIndex !== 'number' || insightIndex < 0) {
      return json({ error: 'insightIndex must be a non-negative number' }, 400);
    }

    if (typeof announcementText !== 'string' || !announcementText.trim()) {
      return json({ error: 'announcementText must be a string' }, 400);
    }

    // ===== 最新の集計結果を取得してバリデーション =====
    const insight = await getLatestOrgAlignmentInsight(admin, companyId);
    if (!insight) {
      return json({ error: 'No insights found' }, 404);
    }

    if (!insight.insights || insight.insights.length <= insightIndex) {
      return json({ error: 'Invalid insight index' }, 404);
    }

    if (insight.id !== insightId) {
      return json({ error: 'Insight ID mismatch' }, 400);
    }

    const targetInsight = insight.insights[insightIndex];
    const sourceInsightId = `${insightId}-${insightIndex}`;

    // ===== 既に shared topic が存在するか確認 =====
    let existingTopic = await checkExistingDraft(admin, companyId, sourceInsightId);

    let topicId: string;

    if (existingTopic) {
      topicId = existingTopic.id;
    } else {
      // shared topic が存在しない場合は作成
      existingTopic = await createSharedTopicDraft(
        admin,
        companyId,
        targetInsight,
        sourceInsightId,
        insightId
      );
      topicId = existingTopic.id;
    }

    try {
      const ids = await insightPublicationIds(admin, insightId, generateInsightKey(targetInsight, insightIndex));
      await checkPublicationText(admin, JSON.stringify([
        announcementText, existingTopic.title, existingTopic.summary,
        existingTopic.recognition_gap, existingTopic.company_axis,
        existingTopic.alignment_result, existingTopic.next_actions,
      ]), ids);
    } catch (failure) {
      if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 400);
      return json({ error: 'announcement_check_failed' }, 503);
    }

    // 告知を更新
    const { error: updateError } = await admin
      .from('org_alignment_shared_topics')
      .update({
        announcement_text: announcementText,
        publication_state: 'published',
        visibility: 'company',
        status: 'published',
        published_at: new Date().toISOString(),
        published_by: userId,
        announcement_updated_at: new Date().toISOString(),
        announcement_updated_by: userId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', topicId)
      .eq('company_id', companyId);

    if (updateError) {
      throw updateError;
    }

    console.log(`[${ROUTE_TAG}] Successfully updated announcement for shared topic ${topicId}`);

    return json({ success: true, topicId }, 200);
  } catch (err: any) {
    console.error(`[ERROR] ${ROUTE_TAG} PATCH:`, err);
    const message = err?.message || String(err);

    return json({ error: message }, 500);
  }
}
