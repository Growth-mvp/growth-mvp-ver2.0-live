import { TEXT_MODEL } from '@/lib/modelConfig';
import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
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
  const requestId = req.nextUrl.searchParams.get('requestId');
  if (requestId && !UUID.test(requestId)) return json({ error: '依頼を確認してください。' }, 400);
  const { data, error } = await access.admin.from('org_alignment_topic_drafts')
    .select(fields).eq('company_id', access.companyId).order('updated_at', { ascending: false });
  if (error) return json({ error: '全社論点を取得できませんでした。' }, 500);
  const drafts = data ?? [];
  // 古い依頼の論点が一覧の取得上限より先にあっても、その論点を開く。
  if (requestId && !drafts.some((draft) => draft.request_id === requestId)) {
    const selected = await access.admin.from('org_alignment_topic_drafts')
      .select(fields).eq('company_id', access.companyId).eq('request_id', requestId).maybeSingle();
    if (selected.error) return json({ error: '依頼の論点を取得できませんでした。' }, 503);
    if (selected.data) drafts.push(selected.data);
  }
  return json({ drafts });
}

export async function POST(req: NextRequest) {
  const access = await authorize(req);
  if (access instanceof NextResponse) return access;
  const { admin, companyId, userId } = access;
  const body = await req.json().catch(() => null);
  if (!body) return json({ error: '入力を確認してください。' }, 400);

  if (body.action === 'generate_from_request') {
    const requestId = typeof body.requestId === 'string' && UUID.test(body.requestId) ? body.requestId : null;
    const sourceText = typeof body.sourceText === 'string' ? body.sourceText.trim() : '';
    const expectedRevision = body.expectedRevision ?? null;
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) return json({ error: '下書きの版を確認してください。' }, 400);
    if (!requestId || !sourceText || sourceText.length > 2000 || body.sanitizedConfirmed !== true) return json({ error: '依頼と匿名化済みの内容を確認してください。' }, 400);
    const { data: request, error: requestError } = await admin.from('org_alignment_requests').select('id, requester_display_name, requester_department').eq('company_id', companyId).eq('id', requestId).maybeSingle();
    if (requestError) return json({ error: '依頼を読み込めませんでした。' }, 503);
    if (!request) return json({ error: '依頼が見つかりません。' }, 404);
    let sourceIds: string[];
    try {
      sourceIds = await requestPublicationIds(admin, companyId, requestId);
      await checkPublicationText(admin, sourceText, sourceIds);
      const department = request.requester_department?.trim();
      const displayName = request.requester_display_name?.trim();
      const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
      if ([department, displayName].some((value) => value && normalize(sourceText).includes(normalize(value)))) return json({ error: '氏名または所属部署が残っています。匿名化してから再度お試しください。' }, 400);
    } catch (failure) {
      if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 400);
      return json({ error: '依頼者情報を照合できないため、AI生成を停止しました。' }, 503);
    }
    const apiKey = (process.env.OPENAI_API_KEY ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!apiKey) return json({ error: 'AI設定を確認できません。' }, 503);
    try {
      const openai = new OpenAI({ apiKey });
      const completion = await openai.chat.completions.create({ model: TEXT_MODEL, reasoning_effort: 'medium', response_format: { type: 'json_object' }, messages: [
        { role: 'system', content: 'あなたは組織課題を全社論点の下書きに整理する編集者です。入力は管理者が個人を推測できる情報を除いたと確認済みです。投稿の表現を転載せず、単一依頼の場合は繰り返しと断定しないでください。事実と仮説を分け、会社の決定を捏造しないでください。JSONのみで title, summary, companyAxis, decision, actionTitle, actionOwner, actionDueDate を返してください。決まっていない内容はdecisionに「未決定」とし、行動が決まっていない場合はaction系を空文字にしてください。' },
        { role: 'user', content: sourceText },
      ] });
      const parsed = JSON.parse(completion.choices?.[0]?.message?.content ?? '{}');
      const content = readTopicContent(parsed);
      if (!content || !content.title || !content.summary || !content.companyAxis || !content.decision) return json({ error: 'AIの論点案を確認できませんでした。もう一度生成してください。' }, 502);
      try {
        await checkPublicationText(admin, Object.values(content).join('\n'), sourceIds);
        const department = request.requester_department?.trim();
        const displayName = request.requester_display_name?.trim();
        const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
        if ([department, displayName].some((value) => value && normalize(Object.values(content).join('\n')).includes(normalize(value)))) return json({ error: 'AI案に氏名または所属部署が含まれています。AI生成をやり直すか手動で編集してください。' }, 422);
      } catch (failure) {
        if (failure instanceof PublicationPrivacyError) return json({ error: failure.message }, 422);
        return json({ error: 'AI案の個人情報照合に失敗しました。' }, 503);
      }
      const { data, error } = await admin.rpc('org_alignment_store_generated_topic', {
        p_company: companyId, p_actor: userId, p_request: requestId, p_expected_revision: expectedRevision, p_content: content,
      });
      if (error?.code === 'PT409' || error?.code === '40001') return json({ error: 'この依頼の論点は別の操作で更新されました。個別依頼から開き直してください。' }, 409);
      if (error?.code === 'P0002') return json({ error: '依頼が見つかりません。' }, 404);
      if (error?.code === '42501') return json({ error: '操作する権限がありません。' }, 403);
      if (error || !data) return json({ error: 'AI案を下書きに保存できませんでした。' }, 500);
      return json({ topicId: data.topicId, revision: data.revision, content });
    } catch { return json({ error: 'AI論点案を作成できませんでした。下書きは公開されていません。' }, 502); }
  }

  // 古い画面の「開く」操作でも、新規の空下書きを保存しない。
  if (body.action === 'create' && body.requestId !== null) {
    if (typeof body.requestId !== 'string' || !UUID.test(body.requestId)) {
      return json({ error: '依頼を確認してください。' }, 400);
    }
    const { data, error } = await admin.from('org_alignment_topic_drafts')
      .select('topic_id').eq('company_id', companyId).eq('request_id', body.requestId).maybeSingle();
    if (error) return json({ error: '論点を取得できませんでした。' }, 503);
    if (!data) return json({ error: '画面を再読み込みしてAI論点案を作成してください。' }, 409);
    return json({ topicId: data.topic_id });
  }

  if (body.action === 'create_manual' || (body.action === 'create' && body.requestId === null)) {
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
  if (error?.code === 'PT409' || error?.code === '40001') return json({ error: '別の操作で論点が更新されました。再読み込みしてください。' }, 409);
  if (error?.code === 'P0002') return json({ error: '元の依頼が残っていないため、この下書きは公開できません。' }, 409);
  if (error?.code === '42501') return json({ error: '操作する権限がありません。' }, 403);
  if (error) return json({ error: '全社論点を更新できませんでした。' }, 500);
  return json({ revision: data });
}
