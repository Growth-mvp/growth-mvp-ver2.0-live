'use client';

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUserStore } from '@/store/userStore';
import { safeGetSession } from '@/utils/supabase/client';
import {
  sanitizeOrgAlignmentShareText,
  type OrgAlignmentShareContent,
  type OrgKnowledgeRole,
} from '@/lib/orgAlignment/consentedKnowledge';

type ConsentItem = {
  id: string;
  source_case_id: string | null;
  content_version: number;
  title: string;
  summary: string;
  structured_content: OrgAlignmentShareContent;
  purpose: string;
  audience_roles: OrgKnowledgeRole[];
  expires_at: string;
  share_consent_at: string;
  ai_reuse_consent_at: string | null;
  approval_status: 'pending_review' | 'approved' | 'rejected' | 'revoked';
  approved_at: string | null;
  revoked_at: string | null;
};

type Props = { sourceCaseId: string | null };
const ROLES: { value: OrgKnowledgeRole; label: string }[] = [
  { value: 'admin', label: '管理者' }, { value: 'manager', label: '管理職' }, { value: 'member', label: '一般社員' },
];
const fields: Array<{ key: keyof OrgAlignmentShareContent; label: string; provenance: string }> = [
  { key: 'employeeVoice', label: '社員の声', provenance: '本人が表明した意見' },
  { key: 'reportedEvents', label: '報告された出来事', provenance: '本人の報告。会社確認済みとは限りません' },
  { key: 'differentCriteria', label: '判断基準の違い', provenance: 'AIの整理' },
  { key: 'recognitionGap', label: '認識のズレ', provenance: 'AIの解釈' },
  { key: 'counterpartyHypothesis', label: '相手側の認識仮説', provenance: '未確認の仮説' },
  { key: 'strategyRelation', label: '経営戦略との関係', provenance: 'AIの整理。会社の正式見解ではありません' },
  { key: 'aiView', label: 'AIの見解', provenance: 'AIの参考意見' },
  { key: 'improvementDirection', label: '改善の方向性', provenance: '検討の参考情報' },
];
const dateAfter = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const summarize = (content: OrgAlignmentShareContent) => fields.map(({ key, label }) => content[key]?.trim() ? `${label}: ${content[key]!.trim()}` : '').filter(Boolean).join('\n').slice(0, 1200);
const statusLabel = (item: ConsentItem) => Date.parse(item.expires_at) <= Date.now() ? '期限切れ・検索対象外' : ({ pending_review: '管理者確認待ち', approved: '管理者確認済み', rejected: '管理者が不承認', revoked: '管理者が利用停止' })[item.approval_status];

export default function ConsentedOrgKnowledgePanel({ sourceCaseId }: Props) {
  const companyId = useUserStore((state) => state.companyId);
  const userId = useUserStore((state) => state.user?.id ?? null);
  const [items, setItems] = useState<ConsentItem[]>([]);
  const [open, setOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState<OrgAlignmentShareContent>({});
  const [audienceRoles, setAudienceRoles] = useState<OrgKnowledgeRole[]>(['admin', 'manager', 'member']);
  const [expiresOn, setExpiresOn] = useState(dateAfter(90));
  const [shareConsent, setShareConsent] = useState(false);
  const [aiReuseConsent, setAiReuseConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requestVersion = useRef(0);

  useEffect(() => {
    requestVersion.current += 1;
    setOpen(false); setEditingItemId(null); setTitle(''); setContent({});
    setShareConsent(false); setAiReuseConsent(false); setItems([]); setNotice(''); setError('');
  }, [companyId, userId]);

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    if (!companyId || !userId) { setItems([]); return; }
    setItems([]);
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) return;
      const response = await fetch(`/api/org-alignment/consented-knowledge?companyId=${encodeURIComponent(companyId)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '共有内容を取得できませんでした。');
      if (version === requestVersion.current) setItems(body.items ?? []);
    } catch (failure) { if (version === requestVersion.current) setError(failure instanceof Error ? failure.message : '共有内容を取得できませんでした。'); }
  }, [companyId, userId]);
  useEffect(() => { void load(); }, [load]);

  const reviewNeeded = useMemo(() => Object.values(content).some((value) => value ? sanitizeOrgAlignmentShareText(value).needsReview : false), [content]);
  const tokenForRequest = async () => {
    const { ok, data } = await safeGetSession();
    const token = ok ? data?.session?.access_token : null;
    if (!token) throw new Error('ログイン情報を確認できません。');
    return token;
  };
  async function openReview() {
    if (!sourceCaseId || !companyId) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const token = await tokenForRequest();
      const response = await fetch(`/api/org-alignment/cases/${encodeURIComponent(sourceCaseId)}/share-draft`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId }), cache: 'no-store',
      });
      const generated = await response.json();
      if (!response.ok) throw new Error(generated.error === 'share_draft_generation_unavailable'
        ? '共有案のAI生成を利用できません。時間をおいて再度お試しください。'
        : '保存済みの本人専用情報から共有案を作成できませんでした。元の文章は共有候補として表示していません。');
      setTitle(generated.title);
      setContent(generated.content);
      setEditingItemId(null);
      setExpiresOn(dateAfter(90)); setAudienceRoles(['admin', 'manager', 'member']);
      setShareConsent(false); setAiReuseConsent(false); setOpen(true);
      if (generated.needsReview) setError('識別や少人数からの推測につながる可能性のある表現を除去・一般化しました。共有前に内容を確認してください。');
    } catch (failure) { setError(failure instanceof Error ? failure.message : '共有案を作成できませんでした。'); }
    finally { setBusy(false); }
  }
  function editExisting(item: ConsentItem) {
    setEditingItemId(item.id); setTitle(item.title); setContent(item.structured_content ?? {});
    setAudienceRoles(item.audience_roles); setExpiresOn(item.expires_at.slice(0, 10));
    setShareConsent(false); setAiReuseConsent(false); setError('内容を変更すると版が更新され、同意と管理者確認はやり直しになります。'); setOpen(true);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId || !sourceCaseId || reviewNeeded) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (!shareConsent) throw new Error('保存と管理者確認への同意が必要です。');
      if (audienceRoles.length === 0) throw new Error('利用対象を1つ以上選択してください。');
      const cleanContent = Object.fromEntries(Object.entries(content).map(([key, value]) => [key, value?.trim()]).filter(([, value]) => Boolean(value))) as OrgAlignmentShareContent;
      const summary = summarize(cleanContent);
      if (!summary) throw new Error('共有する内容を入力してください。');
      const token = await tokenForRequest();
      const payload = { companyId, sourceCaseId, title, summary, structuredContent: cleanContent, contentVersion: editingItemId ? items.find((item) => item.id === editingItemId)?.content_version ?? 1 : 1, audienceRoles, expiresAt: new Date(`${expiresOn}T23:59:59`).toISOString(), shareConsent, aiReuseConsent };
      const response = editingItemId
        ? await fetch(`/api/org-alignment/consented-knowledge/${editingItemId}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, action: 'replace_content' }) })
        : await fetch('/api/org-alignment/consented-knowledge', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '共有用情報を登録できませんでした。');
      setOpen(false); setEditingItemId(null); setNotice(aiReuseConsent ? '共有用情報を登録しました。AI回答への利用は管理者確認後に始まります。' : '共有用情報を保存しました。AI二次利用には同意していないため、検索されません。');
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '共有用情報を登録できませんでした。'); }
    finally { setBusy(false); }
  }
  async function action(item: ConsentItem, action: 'withdraw_ai_reuse' | 'enable_ai_reuse' | 'delete') {
    if (!companyId) return;
    const prompt = action === 'delete' ? '共有用情報を削除しますか？' : action === 'withdraw_ai_reuse' ? 'AI二次利用の同意を撤回しますか？' : 'AI二次利用に同意しますか？再度管理者確認が必要です。';
    if (!window.confirm(prompt)) return;
    setBusy(true); setError('');
    try {
      const token = await tokenForRequest();
      const response = action === 'delete'
        ? await fetch(`/api/org-alignment/consented-knowledge/${item.id}?companyId=${encodeURIComponent(companyId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
        : await fetch(`/api/org-alignment/consented-knowledge/${item.id}`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId, action }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '操作を完了できませんでした。');
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '操作を完了できませんでした。'); }
    finally { setBusy(false); }
  }

  return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div>
      <h2 className="text-xl font-bold text-slate-950">あなたの気づきを、会社の改善に役立てませんか？</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">今回の内容を、個人が特定されにくい形に整理し、他の社員へのAI経営コンサルタントのアドバイスに活用できます。</p>
      {sourceCaseId && (items.some((item) => item.source_case_id === sourceCaseId)
        ? <button type="button" onClick={() => editExisting(items.find((item) => item.source_case_id === sourceCaseId)!)} className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-900">共有内容を確認・編集する</button>
        : <button type="button" disabled={busy} onClick={() => void openReview()} className="mt-3 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-900 disabled:opacity-50">{busy ? 'AIが共有案を作成中…' : 'AIが整理した共有内容を確認する'}</button>)}
    </div>
    {error && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
    {notice && <p role="status" className="rounded bg-slate-100 p-3 text-sm text-slate-800">{notice}</p>}
    {open && <div role="dialog" aria-modal="true" aria-labelledby="org-share-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-3xl space-y-4 overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <div><h3 id="org-share-title" className="text-lg font-bold text-slate-950">AIが整理した共有内容を確認</h3><p className="mt-1 text-sm text-slate-600">共有用の内容は、あなたが確認して登録するまで保存されません。本人の声・報告とAIの解釈・未確認の仮説を分けて表示しています。</p></div>
        <label className="block text-sm font-semibold">テーマ<input className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-normal" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} required /></label>
        <div className="grid gap-3 md:grid-cols-2">{fields.map(({ key, label, provenance }) => <label key={key} className="block text-sm font-semibold">{label}<span className="ml-2 text-xs font-normal text-slate-500">{provenance}</span><textarea className="mt-1 min-h-24 w-full rounded border border-slate-300 px-3 py-2 font-normal" maxLength={1200} value={content[key] ?? ''} onChange={(e) => setContent((current) => ({ ...current, [key]: e.target.value }))} /></label>)}</div>
        {reviewNeeded && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-900">個人や第三者を特定できる可能性のある記述が残っています。共有を保留しています。内容を一般化または削除してください。</p>}
        <details className="rounded border border-slate-200 p-3 text-sm"><summary className="cursor-pointer font-semibold">利用条件と撤回方法</summary><div className="mt-2 space-y-1 text-slate-600"><p>目的: 組織改善の参考情報として他の社員へのAI回答に利用します。</p><p>対象: 選択した社員権限。有効期限まで。管理者が確認してからAI検索対象になります。</p><p>いつでもこの画面の「AI二次利用の同意を撤回」または「共有用情報を削除」から停止できます。匿名性を保証するものではありません。</p></div></details>
        <fieldset className="space-y-2 rounded border border-slate-200 p-3 text-sm"><legend className="px-1 font-semibold">利用対象・期限</legend><div className="flex flex-wrap gap-4">{ROLES.map((role) => <label key={role.value} className="flex items-center gap-2"><input type="checkbox" checked={audienceRoles.includes(role.value)} onChange={(e) => setAudienceRoles((current) => e.target.checked ? [...current, role.value] : current.filter((v) => v !== role.value))} />{role.label}</label>)}<label className="flex items-center gap-2">期限<input type="date" min={dateAfter(1)} max={dateAfter(365)} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} required /></label></div></fieldset>
        <div className="space-y-2 rounded bg-slate-50 p-3 text-sm"><label className="flex items-start gap-2"><input type="checkbox" checked={shareConsent} onChange={(e) => setShareConsent(e.target.checked)} required /><span>この内容の保存と管理者による確認に同意する</span></label><label className="flex items-start gap-2"><input type="checkbox" checked={aiReuseConsent} onChange={(e) => setAiReuseConsent(e.target.checked)} /><span>他の社員へのAI経営コンサルタントの回答に活用することに同意する（任意）</span></label></div>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => { setOpen(false); setEditingItemId(null); }} className="rounded border border-slate-300 px-4 py-2 text-sm">キャンセル</button><button type="submit" disabled={busy || !shareConsent || reviewNeeded} className="rounded bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? '登録中…' : '確認した内容を登録する'}</button></div>
      </form>
    </div>}
    <div className="space-y-3"><h3 className="font-semibold">保存した内容と同意状態</h3>{items.length === 0 ? <p className="text-sm text-slate-600">共有用情報はありません。</p> : items.map((item) => <article key={item.id} className="space-y-2 rounded-xl border border-slate-200 p-4"><div className="flex flex-wrap justify-between gap-2"><h4 className="font-semibold">{item.title}</h4><span className="text-xs">{statusLabel(item)}</span></div><p className="whitespace-pre-wrap text-sm text-slate-700">{item.summary}</p><dl className="grid gap-1 text-xs text-slate-500 sm:grid-cols-2"><div>利用対象: {item.audience_roles.map((role) => ROLES.find((x) => x.value === role)?.label ?? role).join('・')}</div><div>期限: {new Date(item.expires_at).toLocaleDateString()}</div><div>保存・確認同意: {item.share_consent_at ? 'あり' : 'なし'}</div><div>AI二次利用同意: {item.ai_reuse_consent_at ? 'あり' : 'なし'}</div><div>内容の版: {item.content_version}</div></dl><div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => editExisting(item)} className="rounded border px-3 py-1.5 text-xs">共有内容を編集・再同意する</button>{item.ai_reuse_consent_at ? <button type="button" disabled={busy} onClick={() => void action(item, 'withdraw_ai_reuse')} className="rounded border px-3 py-1.5 text-xs">AI二次利用の同意を撤回</button> : item.approval_status !== 'rejected' && item.approval_status !== 'revoked' && <button type="button" disabled={busy} onClick={() => void action(item, 'enable_ai_reuse')} className="rounded border px-3 py-1.5 text-xs">AI二次利用に同意する</button>}<button type="button" disabled={busy} onClick={() => void action(item, 'delete')} className="rounded border border-red-300 px-3 py-1.5 text-xs text-red-700">共有用情報を削除</button></div></article>)}</div>
  </section>;
}
