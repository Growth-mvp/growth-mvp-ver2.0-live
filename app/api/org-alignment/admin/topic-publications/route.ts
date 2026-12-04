import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { readTopicContent, readyToPublish } from '@/lib/orgAlignment/topicPublication';
import {
  checkPublicationText,
  companyPublicationIds,
  PublicationPrivacyError,
  requestPublicationIds,
} from '@/utils/supabase/org-alignment-publication-privacy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fields = 'topic_id, request_id, content, revision, org_alignment_shared_topics!inner(title, publication_state), org_alignment_requests(submitted_summary)';
const json = (value: object, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

async function authorize(req: NextRequest) {
  const companyId = req.nextUrl.searchParams.get('companyId') ?? '';
  if (!UUID.test(companyId)) return json({ error: '会社情報を確認してください。' }, 400);
  const admin = getSupabaseAdmin();
  const mfa = await requireAdminMfa(admin, req);
  if (!mfa.ok) return json({ error: mfa.error }, mfa.status);
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return json({ error: 'ログインしてください。' }, 401);
  const membership = await requireMembership(admin, userId, companyId);
  if (membership?.role !== 'admin') return json({ error: 'この会社の管理者のみ操作できます。' }, 403);
  return { admin, companyId, userId };
}

export async function GET(req: NextRequest) {
  const access = await authorize(req);
  if (access instanceof NextResponse) return access;
  const { data, error } = await access.admin.from('org_alignment_topic_drafts')
    .select(fields).eq('company_id', access.companyId).order('updated_at', { ascending: false });
  if (error) return json({ error: '全社論点を取得できませんでした。' }, 500);
  return json({ drafts: data ?? [] });
}

export async function POST(req: NextRequest) {
  const access = await authorize(req);
  if (access instanceof NextResponse) return access;
  const { admin, companyId, userId } = access;
  const body = await req.json().catch(() => null);
  if (!body) return json({ error: '入力を確認してください。' }, 400);

  if (body.action === 'create') {
    if (body.requestId !== null && (typeof body.requestId !== 'string' || !UUID.test(body.requestId))) {
      return json({ error: '依頼を確認してください。' }, 400);
    }
    const { data, error } = await admin.rpc('org_alignment_create_topic_draft', {
      p_company: companyId, p_actor: userId, p_request: body.requestId,
    });
    if (error?.code === 'P0002') return json({ error: '対応完了した依頼が見つかりません。' }, 404);
    if (error?.code === '42501') return json({ error: '操作する権限がありません。' }, 403);
    if (error) return json({ error: '下書きを作成できませんでした。' }, 500);
    return json({ topicId: data });
  }

  if (body.action === 'create_manual') {
    const { data, error } = await admin.rpc('org_alignment_create_topic_draft', {
      p_company: companyId, p_actor: userId, p_request: null,
    });
    if (error?.code === '42501') return json({ error: '操作する権限がありません。' }, 403);
    if (error) return json({ error: '手動の下書きを作成できませんでした。' }, 500);
    return json({ topicId: data });
  }

  const { action, topicId, revision } = body;
  if (!['save', 'publish', 'hide'].includes(action) || typeof topicId !== 'string' ||
    !UUID.test(topicId) || !Number.isInteger(revision) || revision < 0) {
    return json({ error: '論点と編集内容を確認してください。' }, 400);
  }
  const content = action === 'hide' ? null : readTopicContent(body.content);
  if (action !== 'hide' && !content) return json({ error: '入力の文字数を確認してください。' }, 400);

  if (action === 'publish') {
    if (!content || !readyToPublish(content) || body.reviewed !== true) {
      return json({ error: '必須項目とプレビューを確認してから公開してください。' }, 400);
    }
    const { data: draft, error } = await admin.from('org_alignment_topic_drafts')
      .select('request_id').eq('company_id', companyId).eq('topic_id', topicId).maybeSingle();
    if (error) return json({ error: '元の依頼を確認できません。' }, 503);
    if (!draft) return json({ error: '論点が見つかりません。' }, 404);
    try {
      const ids = draft.request_id
        ? await requestPublicationIds(admin, companyId, draft.request_id)
        : await companyPublicationIds(admin, companyId);
      await checkPublicationText(admin, Object.values(content).join('\n'), ids);
    } catch (failure) {
      if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 400);
      return json({ error: '個人情報の照合ができないため、公開できませんでした。' }, 503);
    }
  }

  const { data, error } = await admin.rpc('org_alignment_save_topic_draft', {
    p_company: companyId, p_actor: userId, p_topic: topicId,
    p_revision: revision, p_action: action, p_content: content,
  });
  if (error?.code === '40001') return json({ error: '別の操作で論点が更新されました。再読み込みしてください。' }, 409);
  if (error?.code === 'P0002') return json({ error: '元の依頼が残っていないため、この下書きは公開できません。' }, 409);
  if (error?.code === '42501') return json({ error: '操作する権限がありません。' }, 403);
  if (error) return json({ error: '全社論点を更新できませんでした。' }, 500);
  return json({ revision: data });
}
