'use client';

import { useCallback, useEffect, useState } from 'react';
import { useUserStore } from '@/store/userStore';
import { safeGetSession } from '@/utils/supabase/client';

type ReviewItem = {
  id: string;
  title: string;
  summary: string;
  purpose: string;
  audience_roles: string[];
  expires_at: string;
  share_consent_at: string | null;
  ai_reuse_consent_at: string | null;
  approval_status: string;
  created_at: string;
};

const audienceLabel = (roles: string[]) => roles.map((role) => ({ admin: '管理者', manager: '管理職', member: '一般社員' }[role] ?? role)).join('・');

export default function ConsentedOrgKnowledgeReviewPanel() {
  const companyId = useUserStore((state) => state.companyId);
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログイン情報を確認できません。');
      const response = await fetch(`/api/org-alignment/admin/consented-knowledge?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '確認対象を読み込めませんでした。');
      setItems(body.items ?? []);
    } catch (failure) { setError(failure instanceof Error ? failure.message : '確認対象を読み込めませんでした。'); }
  }, [companyId]);

  useEffect(() => { void load(); }, [load]);

  async function review(item: ReviewItem, action: 'approve' | 'reject' | 'revoke') {
    if (!companyId) return;
    const prompt = action === 'approve'
      ? '本人の共有・保存とAI二次利用の同意、有効期限、利用範囲を確認しましたか？個人・第三者を特定できる情報や回答原文がないことを確認して承認します。'
      : action === 'reject' ? 'この要約を不承認にしますか？AI検索には使われません。' : '承認を取り消し、今後のAI検索から除外しますか？';
    if (!window.confirm(prompt)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログイン情報を確認できません。');
      const response = await fetch(`/api/org-alignment/admin/consented-knowledge/${item.id}`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, action, reviewConfirmed: action === 'approve' }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '確認結果を保存できませんでした。');
      setNotice(action === 'approve' ? '要約を承認しました。二次利用への同意が有効な場合、選択範囲の社員向け回答に使われます。' : action === 'reject' ? '要約を不承認にしました。' : '承認を取り消しました。');
      await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : '確認結果を保存できませんでした。'); }
    finally { setBusy(false); }
  }

  if (!companyId) return null;
  return <section className="space-y-4 rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm">
    <div><h2 className="text-xl font-bold text-slate-950">社員が同意したAI二次利用要約の確認</h2><p className="mt-1 text-sm leading-6 text-slate-600">個人ルームのケース本文・本人専用下書き・管理者向け集計は表示も検索もしません。社員が別途作成し、共有・保存とAI二次利用の両方に同意した要約だけが表示されます。承認しても匿名性は保証されないため、特定につながる記述がないか確認してください。</p></div>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
    {items.length === 0 ? <p className="text-sm text-slate-500">確認対象はありません。</p> : items.map((item) => <article key={item.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{item.title}</h3><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{item.approval_status}</span></div>
      <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">{item.summary}</p>
      <dl className="grid gap-1 text-xs text-slate-500 sm:grid-cols-2"><div>目的: 他の社員へのAI回答で組織改善の参考情報にする</div><div>公開範囲: {audienceLabel(item.audience_roles)}</div><div>共有・保存同意: {item.share_consent_at ? 'あり' : 'なし'}</div><div>AI二次利用同意: {item.ai_reuse_consent_at ? 'あり' : 'なし'}</div><div>有効期限: {new Date(item.expires_at).toLocaleDateString()}</div><div>登録日: {new Date(item.created_at).toLocaleDateString()}</div></dl>
      <p className="text-xs text-amber-800">レビュー時に、本人・第三者が特定される情報、回答原文、第三者の機微情報、少数集団から推測できる記述がないか確認してください。要約を使っても投稿者の匿名性は保証されません。</p>
      <div className="flex flex-wrap gap-2">{item.approval_status === 'pending_review' && <><button type="button" disabled={busy || !item.ai_reuse_consent_at || !item.share_consent_at} onClick={() => void review(item, 'approve')} className="rounded bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">確認して承認</button><button type="button" disabled={busy} onClick={() => void review(item, 'reject')} className="rounded border border-slate-300 px-3 py-1.5 text-xs">不承認</button></>}{item.approval_status === 'approved' && <button type="button" disabled={busy} onClick={() => void review(item, 'revoke')} className="rounded border border-red-300 px-3 py-1.5 text-xs text-red-700">承認取消</button>}</div>
    </article>)}
  </section>;
}
