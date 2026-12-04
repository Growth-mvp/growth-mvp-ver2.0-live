'use client';

import { useCallback, useEffect, useState } from 'react';
import { safeGetSession } from '@/utils/supabase/client';
import { emptyTopicContent, readyToPublish } from '@/lib/orgAlignment/topicPublication';
import type { TopicContent, TopicDraft } from '@/lib/orgAlignment/topicPublication';

const labels = { draft: '下書き', published: '公開中', hidden: '非公開' };
const fields = [
  ['title', '論点名', 120], ['summary', '繰り返し起きる認識のズレ', 2000],
  ['companyAxis', '会社としてそろえる判断基準', 2000], ['decision', '決まった対応', 2000],
  ['actionTitle', '次に行うこと（任意）', 2000], ['actionOwner', '担当', 2000],
  ['actionDueDate', '期限', 10],
] as const;

export default function TopicPublicationPanel({ companyId, requestId }: { companyId: string; requestId: string | null }) {
  const [drafts, setDrafts] = useState<TopicDraft[]>([]);
  const [active, setActive] = useState<TopicDraft | null>(null);
  const [content, setContent] = useState<TopicContent>(emptyTopicContent);
  const [preview, setPreview] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [aiSourceText, setAiSourceText] = useState('');
  const [aiSourceConfirmed, setAiSourceConfirmed] = useState(false);

  const fetchTopic = useCallback(async (body?: object) => {
    const { ok, data } = await safeGetSession();
    const token = data?.session?.access_token;
    if (!ok || !token) throw new Error('再ログインしてください。');
    const response = await fetch('/api/org-alignment/admin/topic-publications?companyId=' + encodeURIComponent(companyId), {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '全社論点を操作できませんでした。');
    return result;
  }, [companyId]);

  const select = useCallback((draft: TopicDraft | null) => {
    setActive(draft);
    setContent({ ...emptyTopicContent, ...draft?.content });
    setAiSourceText(draft?.org_alignment_requests?.submitted_summary ?? '');
    setAiSourceConfirmed(false);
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
        const created = requestId ? await fetchTopic({ action: 'create', requestId }) : null;
        const { drafts: loaded } = await fetchTopic() as { drafts: TopicDraft[] };
        if (cancelled) return;
        setDrafts(loaded);
        select(loaded.find((item) => item.topic_id === created?.topicId) ?? loaded[0] ?? null);
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : '全社論点を取得できませんでした。');
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [fetchTopic, requestId, select]);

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
    if (!active?.request_id || busy || !aiSourceText.trim() || !aiSourceConfirmed) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await fetchTopic({ action: 'generate_from_request', requestId: active.request_id, sourceText: aiSourceText.trim(), sanitizedConfirmed: true }) as { topicId: string; content: TopicContent };
      const { drafts: loaded } = await fetchTopic() as { drafts: TopicDraft[] };
      setDrafts(loaded); select(loaded.find((item) => item.topic_id === result.topicId) ?? null);
      setNotice('AIが論点案を下書きしました。内容を編集し、公開するか管理者が判断してください。');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'AI論点案を作成できませんでした。'); }
    finally { setBusy(false); }
  };

  const createManualDraft = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { topicId } = await fetchTopic({ action: 'create_manual' }) as { topicId: string };
      const { drafts: loaded } = await fetchTopic() as { drafts: TopicDraft[] };
      setDrafts(loaded);
      select(loaded.find((item) => item.topic_id === topicId) ?? null);
      setNotice('手動の全社論点の下書きを作成しました。内容を入力して公開前に確認してください。');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '手動の下書きを作成できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  const state = active?.org_alignment_shared_topics.publication_state;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-xl font-bold text-slate-950">全社論点の公開</h2>
      <p className="mt-1 text-sm text-slate-600">全社一括再集計と個別依頼の論点化は別の機能です。個別依頼からAIで下書きを作り、管理者が確認して公開を決定します。</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-3 text-sm text-emerald-700">{notice}</p>}
      {busy && <p className="mt-3 text-sm text-slate-600">処理中…</p>}
      <button type="button" disabled={busy} onClick={() => void createManualDraft()}
        className="mt-4 rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        手動で新しい全社論点を作成
      </button>
      {drafts.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {drafts.map((item) => (
            <button key={item.topic_id} type="button" disabled={busy}
              aria-pressed={active?.topic_id === item.topic_id}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm aria-pressed:bg-slate-100"
              onClick={() => { setError(''); setNotice(''); select(item); }}>
              {item.content.title || item.org_alignment_shared_topics.title}（{labels[item.org_alignment_shared_topics.publication_state]}）
            </button>
          ))}
        </div>
      )}
      {active && (
        <div className="mt-5 space-y-4">
          {state === 'published' && <p className="text-sm text-slate-600">公開内容を更新するまで、社員には現在の版が表示されます。</p>}
          {active.org_alignment_requests?.submitted_summary && (
            <details className="rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer font-semibold">元の依頼を確認する（管理者向け）</summary>
              <p className="mt-2 whitespace-pre-wrap text-slate-700">{active.org_alignment_requests.submitted_summary}</p>
            </details>
          )}
          {active.request_id && state !== 'published' && (
            <div className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50 p-4">
              <h3 className="font-semibold text-indigo-950">個別依頼からAIで全社論点案を作成</h3>
              <p className="text-sm leading-6 text-indigo-900">下の文章を編集し、氏名・部署・顧客名・案件名など個人や案件を推測できる情報を除いてください。確認後の文章だけをAIに送り、公開用の論点案を作ります。</p>
              <textarea value={aiSourceText} onChange={(event) => { setAiSourceText(event.target.value); setAiSourceConfirmed(false); }} rows={5} maxLength={2000} disabled={busy} aria-label="AIに渡す匿名化済みの内容" className="w-full rounded-lg border border-indigo-300 bg-white p-3 text-sm" />
              <label className="flex items-start gap-2 text-sm text-indigo-950"><input type="checkbox" checked={aiSourceConfirmed} onChange={(event) => setAiSourceConfirmed(event.target.checked)} disabled={busy} />個人や案件を推測できる情報を除き、AIへ送る内容を確認しました。</label>
              <button type="button" disabled={busy || !aiSourceConfirmed || !aiSourceText.trim()} onClick={() => void generateFromRequest()} className="rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? '論点案を作成中…' : '確認した内容からAIで論点案を作る'}</button>
              <p className="text-xs text-indigo-900">AIは下書きだけを作成します。全社への公開は、管理者が内容を確認して「全社に公開」を押すまで行われません。</p>
            </div>
          )}
          {!active.request_id && (
            <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
              管理者が手動で作成した論点です。個人の投稿を外部AIへ送ることなく、入力内容を確認して公開できます。
            </p>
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
