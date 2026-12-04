// /app/api/org-alignment/admin/shared-topics/[id]/route.ts
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSharedTopicById, updateSharedTopic } from '@/utils/supabase/org-alignment-shared-topics-server';
import { requireAdminMfa } from '@/lib/server/mfaGuard';

const ROUTE_TAG = 'app/api/org-alignment/admin/shared-topics/[id]';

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
 * PATCH /api/org-alignment/admin/shared-topics/[id]
 *
 * 管理者がステータスや公開状態を更新する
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

    const membership = await requireMembership(admin, userId);
    if (!membership) return json({ error: 'forbidden' }, 403);

    // admin ロール必須
    if (membership.role !== 'admin') {
      return json({ error: 'Access denied. Admin role required.' }, 403);
    }

    const companyId = membership.companyId;
    const topicId = params.id;

    // ===== トピックの存在確認 =====
    const existingTopic = await getSharedTopicById(admin, companyId, topicId);
    if (!existingTopic) {
      return json({ error: 'Topic not found' }, 404);
    }
    if (existingTopic.publication_state != null) {
      return json({ error: '全社論点の公開画面から操作してください。' }, 409);
    }

    const body = await req.json();
    const { status, visibility } = body;

    if (!status && !visibility) {
      return json({ error: 'At least one field (status or visibility) must be provided' }, 400);
    }

    // ===== 更新処理 =====
    const updates: any = {};

    if (status) {
      const validStatuses = ['draft', 'published', 'in_alignment', 'action_planned', 'reflected_to_strategy', 'closed'];
      if (!validStatuses.includes(status)) {
        return json({ error: `Invalid status: ${status}` }, 400);
      }
      updates.status = status;
    }

    if (visibility) {
      const validVisibilities = ['company', 'draft'];
      if (!validVisibilities.includes(visibility)) {
        return json({ error: `Invalid visibility: ${visibility}` }, 400);
      }
      updates.visibility = visibility;
    }

    if (status === 'published' || visibility === 'company') {
      return json({ error: '内容を確認した告知から公開してください。' }, 409);
    }

    const updatedTopic = await updateSharedTopic(admin, companyId, topicId, updates);

    console.log(`[${ROUTE_TAG}] Successfully updated shared topic ${topicId}`);

    return json({ topic: updatedTopic }, 200);
  } catch (err: any) {
    console.error(`[ERROR] ${ROUTE_TAG}:`, err);
    const message = err?.message || String(err);

    return json({ error: message }, err?.status || 500);
  }
}
