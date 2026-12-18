'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useUserStore } from '@/store/userStore';
import { safeGetSession } from '@/utils/supabase/client';
import type { OrgKnowledgeRole } from '@/lib/orgAlignment/consentedKnowledge';

type ConsentItem = {
  id: string;
  title: string;
  summary: string;
  purpose: string;
  audience_roles: OrgKnowledgeRole[];
  expires_at: string;
  share_consent_at: string;
  ai_reuse_consent_at: string | null;
  approval_status: 'pending_review' | 'approved' | 'rejected' | 'revoked';
  approved_at: string | null;
  revoked_at: string | null;
};

const ROLES: { value: OrgKnowledgeRole; label: string }[] = [
  { value: 'admin', label: '管理者' }, { value: 'manager', label: '管理職' }, { value: 'member', label: '一般社員' },
];
const dateAfter = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

function statusLabel(item: ConsentItem): string {
  if (Date.parse(item.expires_at) <= Date.now()) return '期限切れ・検索対象外';
  const status = item.approval_status;
  return ({ pending_review: '管理者確認待ち', approved: '管理者確認済み', rejected: '管理者が不承認', revoked: '管理者が利用停止' })[status];
}

export default function ConsentedOrgKnowledgePanel() {
  const companyId = useUserStore((state) => state.companyId);
  const [items, setItems] = useState<ConsentItem[]>([]);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [audienceRoles, setAudienceRoles] = useState<OrgKnowledgeRole[]>([]);
  const [expiresOn, setExpiresOn] = useState(dateAfter(90));
  const [shareConsent, setShareConsent] = useState(false);
  const [aiReuseConsent, setAiReuseConsent] = useState(false);
  const [authoredSummary, setAuthoredSummary] = useState(false);
  const [noRawResponses, setNoRawResponses] = useState(false);
  const [noPersonalIdentifiers, setNoPersonalIdentifiers] = useState(false);
  const [noThirdPartySensitiveDetails, setNoThirdPartySensitiveDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) return;
      const response = await fetch(`/api/org-alignment/consented-knowledge?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '同意記録を取得できませんでした。');
      setItems(body.items ?? []);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '同意記録を取得できませんでした。');
    }
  }, [companyId]);

  useEffect(() => { void load(); }, [load]);

  const tokenForRequest = async () => {
    const { ok, data } = await safeGetSession();
    const token = ok ? data?.session?.access_token : null;
    if (!token) throw new Error('ログイン情報を確認できません。');
    return token;
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId) return;
    setBusy(true); setError(''); setNotice('');
    try {
      if (audienceRoles.length === 0) throw new Error('利用する社員の公開範囲を1つ以上選んでください。');
      const token = await tokenForRequest();
      const expiresAt = new Date(`${expiresOn}T23:59:59`).toISOString();
      const response = await fetch('/api/org-alignment/consented-knowledge', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, title, summary, audienceRoles, expiresAt, shareConsent, aiReuseConsent,
          confirms: { authoredSummary, noRawResponses, noPersonalIdentifiers, noThirdPartySensitiveDetails },
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '要約を保存できませんでした。');
      setTitle(''); setSummary(''); setAudienceRoles([]); setExpiresOn(dateAfter(90));
      setShareConsent(false); setAiReuseConsent(false); setAuthoredSummary(false); setNoRawResponses(false);
      setNoPersonalIdentifiers(false); setNoThirdPartySensitiveDetails(false);
      setNotice('共有・保存の同意を記録しました。AI二次利用は、別途同意し管理者確認が完了した場合だけ始まります。');
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '要約を保存できませんでした。');
    } finally { setBusy(false); }
  }

  async function updateConsent(item: ConsentItem, action: 'withdraw_ai_reuse' | 'enable_ai_reuse') {
    if (!companyId) return;
    const prompt = action === 'withdraw_ai_reuse'
      ? 'AI回答での二次利用を撤回します。撤回後は次の検索から対象外になります。共有・保存記録は残ります。'
      : 'AI回答での二次利用に同意します。再度管理者確認を受け、確認後に選択した社員への回答で参照されます。';
    if (!window.confirm(prompt)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const token = await tokenForRequest();
      const response = await fetch(`/api/org-alignment/consented-knowledge/${item.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, action }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '同意を更新できませんでした。');
      setNotice(action === 'withdraw_ai_reuse' ? 'AI二次利用への同意を撤回しました。' : '同意を記録しました。再度管理者確認が必要です。');
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '同意を更新できませんでした。'); }
    finally { setBusy(false); }
  }

  async function remove(item: ConsentItem) {
    if (!companyId || !window.confirm('共有・保存への同意を撤回し、この要約を完全に削除しますか？')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const token = await tokenForRequest();
      const response = await fetch(`/api/org-alignment/consented-knowledge/${item.id}?companyId=${encodeURIComponent(companyId)}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '削除できませんでした。');
      setNotice('共有・保存への同意を撤回し、要約を削除しました。');
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '削除できませんでした。'); }
    finally { setBusy(false); }
  }

  return <section className="space-y-5 rounded-2xl border border-indigo-200 bg-indigo-50/60 p-5 md:p-6">
    <div>
      <p className="text-xs font-semibold tracking-wide text-indigo-700">任意・別個の同意</p>
      <h2 className="mt-1 text-xl font-bold text-slate-950">AI回答での二次利用</h2>
      <p className="mt-2 text-sm leading-7 text-slate-700">通常のAI相談、個人ルームの入力・履歴・下書き、管理者向け集計はここへ取り込みません。ご自身で組織的な観点に書き直した要約を別に登録し、共有・保存に同意した場合だけ管理者が確認できます。AI回答での二次利用には、もう一つの同意と管理者確認が必要です。初期状態はどちらも未同意です。</p>
      <p className="mt-2 text-sm leading-7 text-slate-700">目的は、同意した要約を、選択した会社メンバー権限の他の社員へのAI経営コンサルタント回答で組織改善の参考にすることです。個人や第三者を推測できる情報、回答原文、名簿、給与・査定、健康・家庭事情など第三者の機微情報は入力しないでください。匿名性は保証されません。管理者や利用者が内容から投稿者を推測する可能性があります。</p>
    </div>

    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}

    <form onSubmit={submit} className="space-y-4 rounded-xl border border-indigo-100 bg-white p-4">
      <h3 className="font-semibold">組織の観点として共有する要約</h3>
      <label className="block space-y-1 text-sm"><span>見出し</span><input className="w-full rounded-md border border-slate-300 px-3 py-2" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} required /></label>
      <label className="block space-y-1 text-sm"><span>ご自身で書き直した要約</span><textarea className="w-full rounded-md border border-slate-300 px-3 py-2" value={summary} maxLength={1200} rows={4} onChange={(event) => setSummary(event.target.value)} required placeholder="出来事の原文ではなく、制度・役割・連携など組織として見直せる点を、ご自身の言葉でまとめてください。" /></label>
      <fieldset className="space-y-2 text-sm"><legend className="font-semibold">利用できる社員の範囲（必須）</legend>
        {ROLES.map((role) => <label key={role.value} className="mr-4 inline-flex gap-2"><input type="checkbox" checked={audienceRoles.includes(role.value)} onChange={(event) => setAudienceRoles((current) => event.target.checked ? [...current, role.value] : current.filter((value) => value !== role.value))} />{role.label}</label>)}
      </fieldset>
      <label className="block max-w-xs space-y-1 text-sm"><span>有効期限（最長1年）</span><input type="date" min={dateAfter(1)} max={dateAfter(365)} className="w-full rounded-md border border-slate-300 px-3 py-2" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} required /></label>
      <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
        <label className="flex items-start gap-2"><input type="checkbox" checked={shareConsent} onChange={(event) => setShareConsent(event.target.checked)} required /><span><strong>共有・保存への同意:</strong> この要約、選択した公開範囲、目的、有効期限が会社のシステムに保存され、管理者確認の対象になることに同意します。</span></label>
        <label className="flex items-start gap-2"><input type="checkbox" checked={aiReuseConsent} onChange={(event) => setAiReuseConsent(event.target.checked)} /><span><strong>AI回答での二次利用への同意（任意）:</strong> 管理者確認後、他の社員へのAI経営コンサルタント回答にこの要約を参考情報として使うことに同意します。未チェックなら検索されません。</span></label>
      </div>
      <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm"><legend className="px-1 font-semibold">内容の確認</legend>
        <label className="flex gap-2"><input type="checkbox" checked={authoredSummary} onChange={(event) => setAuthoredSummary(event.target.checked)} required />本人が組織的な観点に書き直した要約です。AI相談やケースの文章を転記していません。</label>
        <label className="flex gap-2"><input type="checkbox" checked={noRawResponses} onChange={(event) => setNoRawResponses(event.target.checked)} required />回答原文や回答者名簿を含みません。</label>
        <label className="flex gap-2"><input type="checkbox" checked={noPersonalIdentifiers} onChange={(event) => setNoPersonalIdentifiers(event.target.checked)} required />自分や他人を特定できる情報を含みません。</label>
        <label className="flex gap-2"><input type="checkbox" checked={noThirdPartySensitiveDetails} onChange={(event) => setNoThirdPartySensitiveDetails(event.target.checked)} required />第三者の健康、家庭事情、給与、査定など機微情報を含みません。</label>
      </fieldset>
      <button disabled={busy || !shareConsent || !authoredSummary || !noRawResponses || !noPersonalIdentifiers || !noThirdPartySensitiveDetails} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? '保存中…' : '確認内容を保存して管理者確認へ'}</button>
    </form>

    <div className="space-y-3">
      <h3 className="font-semibold">共有・保存した内容と同意状態</h3>
      {items.length === 0 ? <p className="text-sm text-slate-600">共有・保存した要約はありません。</p> : items.map((item) => <article key={item.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap justify-between gap-2"><h4 className="font-semibold">{item.title}</h4><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{statusLabel(item)}</span></div>
        <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">{item.summary}</p>
        <dl className="grid gap-1 text-xs text-slate-500 sm:grid-cols-2"><div>目的: 組織改善の参考情報として他社員へのAI回答に使用</div><div>公開範囲: {item.audience_roles.map((role) => ROLES.find((candidate) => candidate.value === role)?.label ?? role).join('・')}</div><div>共有・保存同意: {item.share_consent_at ? 'あり' : 'なし'}</div><div>AI二次利用同意: {item.ai_reuse_consent_at ? 'あり' : 'なし'}</div><div>有効期限: {new Date(item.expires_at).toLocaleDateString()}</div><div>管理者確認: {item.approved_at ? new Date(item.approved_at).toLocaleDateString() : '未完了'}</div></dl>
        <div className="flex flex-wrap gap-2 pt-1">
          {item.ai_reuse_consent_at ? <button type="button" disabled={busy} onClick={() => void updateConsent(item, 'withdraw_ai_reuse')} className="rounded border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-800">AI二次利用の同意を撤回</button> : item.approval_status !== 'rejected' && item.approval_status !== 'revoked' && <button type="button" disabled={busy} onClick={() => void updateConsent(item, 'enable_ai_reuse')} className="rounded border border-indigo-300 px-3 py-1.5 text-xs font-semibold text-indigo-800">AI二次利用に同意する</button>}
          <button type="button" disabled={busy} onClick={() => void remove(item)} className="rounded border border-red-300 px-3 py-1.5 text-xs font-semibold text-red-700">共有・保存の同意を撤回して削除</button>
        </div>
      </article>)}
    </div>
  </section>;
}
