'use client';

import { useCallback, useEffect, useState } from 'react';
import { safeGetSession } from '@/utils/supabase/client';
import { emptyTopicContent, readyToPublish, topicListTitle } from '@/lib/orgAlignment/topicPublication';
import type { TopicContent, TopicDraft, TopicSourceRequest } from '@/lib/orgAlignment/topicPublication';

const labels = { draft: '下書き', published: '公開中', hidden: '非公開' };
const fields = [
  ['title', '論点名', 120], ['summary', '繰り返し起きる認識のズレ', 2000],
  ['companyAxis', '会社としてそろえる判断基準', 2000], ['decision', '決まった対応', 2000],
  ['actionTitle', '次に行うこと（任意）', 2000], ['actionOwner', '担当', 2000],
  ['actionDueDate', '期限', 10],
] as const;

export default function TopicPublicationPanel({ companyId, request }: { companyId: string; request: TopicSourceRequest | null }) {
  const [drafts, setDrafts] = useState<TopicDraft[]>([]);
  const [active, setActive] = useState<TopicDraft | null>(null);
  const [content, setContent] = useState<TopicContent>(emptyTopicContent);
  const [preview, setPreview] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [aiSourceText, setAiSourceText] = useState('');
  const [source, setSource] = useState<TopicSourceRequest | null>(null);
  const requestId = request?.id;

  const fetchTopic = useCallback(async (body?: object) => {
    const { ok, data } = await safeGetSession();
    const token = data?.session?.access_token;
    if (!ok || !token) throw new Error('再ログインしてください。');
    const params = new URLSearchParams({ companyId });
    if (!body && requestId) params.set('requestId', requestId);
    const response = await fetch('/api/org-alignment/admin/topic-publications?' + params, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '全社論点を操作できませんでした。');
    return result;
  }, [companyId, requestId]);

  const select = useCallback((draft: TopicDraft | null, requestSource?: TopicSourceRequest | null) => {
    const selectedSource = requestSource ?? (draft?.request_id ? {
      id: draft.request_id, summary: draft.org_alignment_requests?.submitted_summary ?? null,
    } : null);
    setActive(draft);
    setContent({ ...emptyTopicContent, ...draft?.content });
    setSource(selectedSource);
    setAiSourceText(selectedSource?.summary ?? '');
    setPreview(false);
    setReviewed(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError('');
    setNotice('');
    const load = async () => {
      try {
        const { drafts: loaded } = await fetchTopic() as { drafts: TopicDraft[] };
        if (cancelled) return;
        setDrafts(loaded);
        const selected = request ? loaded.find((item) => item.request_id === request.id) : loaded.find(topicListTitle);
        select(selected ?? null, request);
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : '全社論点を取得できませんでした。');
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [fetchTopic, request, select]);

  const save = async (action: 'save' | 'publish' | 'hide') => {
    if (!active || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { revision } = await fetchTopic({ action, topicId: active.topic_id, revision: active.revision, content, reviewed });
      const current = active.org_alignment_shared_topics;
      const updated: TopicDraft = {
        ...active, revision, content: action === 'hide' ? active.content : content,
        org_alignment_shared_topics: {
          title: action === 'publish' ? content.title : current.title,
          publication_state: action === 'publish' ? 'published' : action === 'hide' ? 'hidden' : current.publication_state,
        },
      };
      setDrafts((list) => list.map((draft) => draft.topic_id === updated.topic_id ? updated : draft));
      if (action === 'hide') setActive(updated);
      else select(updated);
      setReviewed(false);
      setNotice(action === 'publish' ? '全社に公開しました。' : action === 'hide' ? '非公開にしました。' : '下書きを保存しました。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '全社論点を保存できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  const generateFromRequest = async () => {
    if (!source || busy || !aiSourceText.trim()) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await fetchTopic({
        action: 'generate_from_request', requestId: source.id, sourceText: aiSourceText.trim(),
        expectedRevision: active?.revision ?? null, sanitizedConfirmed: true,
      }) as { topicId: string; content: TopicContent; revision: number };
      const draft: TopicDraft = {
        topic_id: result.topicId, request_id: source.id, revision: result.revision, content: result.content,
        org_alignment_shared_topics: active?.org_alignment_shared_topics ?? { publication_state: 'draft', title: '' },
        org_alignment_requests: { submitted_summary: source.summary },
      };
      setDrafts((items) => [draft, ...items.filter((item) => item.topic_id !== draft.topic_id)]);
      setActive(draft);
      setContent(result.content);
      setPreview(false);
      setReviewed(false);
      setNotice('AIが論点案を下書きしました。内容を編集し、公開するか管理者が判断してください。');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'AI論点案を作成できませんでした。'); }
    finally { setBusy(false); }
  };

  const state = active?.org_alignment_shared_topics.publication_state;
  const listed = drafts.flatMap((draft) => {
    const title = topicListTitle(draft);
    return title ? [{ draft, title }] : [];
  });
  const editing = active && topicListTitle(active);
  const generationForm = source && state !== 'published' && (
    <div className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50 p-4">
      <label className="block font-semibold text-indigo-950" htmlFor="topic-ai-source">AIに渡す文章</label>
      <p className="text-sm leading-6 text-indigo-900">氏名・部署・顧客名・案件名など、個人や案件を推測できる情報を除いてください。確認した文章だけをAIに送信します。</p>
      <textarea id="topic-ai-source" value={aiSourceText} onChange={(event) => setAiSourceText(event.target.value)} rows={5} maxLength={2000} disabled={busy} className="w-full rounded-lg border border-indigo-300 bg-white p-3 text-sm" />
      <button type="button" disabled={busy || !aiSourceText.trim()} onClick={() => void generateFromRequest()} className="rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">確認した文章をAIへ送り論点案を作る</button>
    </div>
  );
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-xl font-bold text-slate-950">全社論点の公開</h2>
      <p className="mt-1 text-sm text-slate-600">AIが作成した案は下書きに保存されます。社員への公開は管理者が決めます。</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-3 text-sm text-emerald-700">{notice}</p>}
      {busy && <p className="mt-3 text-sm text-slate-600">処理中…</p>}
      {!busy && !error && listed.length === 0 && !source && (
        <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
          全社論点はまだありません。「個別依頼」からAI論点案を作成できます。
        </p>
      )}
      {listed.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {listed.map(({ draft: item, title }) => (
            <button key={item.topic_id} type="button" disabled={busy}
              aria-pressed={active?.topic_id === item.topic_id}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm aria-pressed:bg-slate-100"
              onClick={() => { setError(''); setNotice(''); select(item); }}>
              {title}（{labels[item.org_alignment_shared_topics.publication_state]}）
            </button>
          ))}
        </div>
      )}
      {!editing && generationForm && <div className="mt-5">{generationForm}</div>}
      {active && editing && (
        <div className="mt-5 space-y-4">
          {state === 'published' && <p className="text-sm text-slate-600">公開内容を更新するまで、社員には現在の版が表示されます。</p>}
          {active.org_alignment_requests?.submitted_summary && (
            <details className="rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer font-semibold">元の依頼を確認する（管理者向け）</summary>
              <p className="mt-2 whitespace-pre-wrap text-slate-700">{active.org_alignment_requests.submitted_summary}</p>
            </details>
          )}
          {generationForm && (
            <details key={active.topic_id} className="space-y-2">
              <summary className="cursor-pointer text-sm font-semibold">AIで論点案を作り直す</summary>
              {generationForm}
            </details>
          )}
          {preview ? (
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-4">
              <h3 className="font-semibold">社員に表示される内容</h3>
              <dl className="mt-3 grid gap-3">
                {fields.map(([key, label]) => content[key].trim() && (
                  <div key={key}><dt className="text-sm font-semibold">{label}</dt><dd className="whitespace-pre-wrap text-sm">{content[key].trim()}</dd></div>
                ))}
              </dl>
              <label className="mt-4 flex items-start gap-2 text-sm">
                <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
                個人を推測できる記述がないことを確認しました。
              </label>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map(([key, label, max]) => (
                <label key={key} className="block space-y-1 text-sm font-semibold">
                  {label}
                  {['summary', 'companyAxis', 'decision'].includes(key) ? (
                    <textarea value={content[key]} maxLength={max} disabled={busy} rows={3}
                      className="w-full rounded-lg border border-slate-300 p-2 font-normal"
                      onChange={(event) => setContent({ ...content, [key]: event.target.value })} />
                  ) : (
                    <input type={key === 'actionDueDate' ? 'date' : 'text'} value={content[key]} maxLength={max} disabled={busy}
                      className="w-full rounded-lg border border-slate-300 p-2 font-normal"
                      onChange={(event) => setContent({ ...content, [key]: event.target.value })} />
                  )}
                </label>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" onClick={() => void save('save')}>下書きを保存</button>
            <button type="button" disabled={busy} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" onClick={() => { setReviewed(false); setPreview(!preview); }}>
              {preview ? '編集に戻る' : '公開前に確認'}
            </button>
            {preview && (
              <button type="button" disabled={busy || !reviewed || !readyToPublish(content)}
                className="rounded-lg bg-accent-action px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                onClick={() => void save('publish')}>
                {state === 'published' ? '更新内容を公開' : '全社に公開'}
              </button>
            )}
            {state === 'published' && <button type="button" disabled={busy}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              onClick={() => { if (window.confirm('この論点を非公開にしますか？')) void save('hide'); }}>非公開にする</button>}
          </div>
          {preview && !readyToPublish(content) && <p className="text-sm text-slate-600">論点名、認識のズレ、判断基準、対応を入力してください。次に行うことを記載する場合は担当と期限も必要です。</p>}
        </div>
      )}
    </section>
  );
}
