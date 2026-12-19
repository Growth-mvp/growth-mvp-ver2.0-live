'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import AdminGuard from '@/app/admin/AdminGuard';
import { useUserStore } from '@/store/userStore';
import { safeGetSession } from '@/utils/supabase/client';
import type { CompanyKnowledgeRow, CompanyKnowledgeKind } from '@/lib/companyKnowledge/schema';

const inputClass = 'w-full rounded-md border border-gray-300 px-3 py-2 text-sm';
const dateInDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const today = dateInDays(0);
const splitLines = (value: string) => value.split(/[\n,、]/u).map((item) => item.trim()).filter(Boolean);
type TargetMember = { userId: string; role: string; job_title?: string | null; grade_label?: string | null; knowledge_target_verified_at?: string | null };

export default function CompanyKnowledgeAdminPage() {
  const companyId = useUserStore((state) => state.companyId);
  const [items, setItems] = useState<CompanyKnowledgeRow[]>([]);
  const [members, setMembers] = useState<TargetMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [kind, setKind] = useState<CompanyKnowledgeKind>('official_policy');

  const loadItems = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      const res = await fetch(`/api/admin/company-knowledge?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '一覧を取得できませんでした。');
      setItems(body.items ?? []);
      const membersResponse = await fetch(`/api/admin/company-knowledge/members?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      const membersBody = await membersResponse.json();
      if (!membersResponse.ok) throw new Error(membersBody.error || '対象者一覧を取得できませんでした。');
      setMembers(membersBody.members ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '一覧を取得できませんでした。');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => { void loadItems(); }, [loadItems]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!companyId) return;
    const formElement = event.currentTarget;
    setSaving(true);
    setMessage('');
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      const form = new FormData(formElement);
      const isSurvey = kind === 'survey_summary' || kind === 'organization_assessment_summary';
      const response = await fetch('/api/admin/company-knowledge', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, topicKey: form.get('topicKey'), kind, title: form.get('title'), summary: form.get('summary'),
          versionNo: Number(form.get('versionNo')), effectiveFrom: form.get('effectiveFrom'),
          effectiveUntil: form.get('effectiveUntil') || null,
          expiresAt: new Date(`${form.get('expiresAt')}T23:59:59+09:00`).toISOString(),
          sourceLabel: form.get('sourceLabel'), audienceRoles: form.getAll('audienceRoles'),
          targetJobTitles: splitLines(String(form.get('targetJobTitles') || '')),
          targetGrades: splitLines(String(form.get('targetGrades') || '')),
          ...(isSurvey ? {
            surveyName: form.get('surveyName'), surveyPeriodFrom: form.get('surveyPeriodFrom'),
            surveyPeriodUntil: form.get('surveyPeriodUntil') || null,
            surveyQuestions: splitLines(String(form.get('surveyQuestions') || '')),
            targetPopulation: form.get('targetPopulation'), populationCount: Number(form.get('populationCount')),
            responseCount: Number(form.get('responseCount')), usageScope: form.get('usageScope'),
            aggregateConfirmed: form.get('aggregateConfirmed') === 'on',
          } : {}),
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '下書きを登録できませんでした。');
      formElement.reset();
      setKind('official_policy');
      setMessage('下書きを登録しました。承認後に、適用対象の利用者への検索でのみ使われます。');
      await loadItems();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下書きを登録できませんでした。');
    } finally {
      setSaving(false);
    }
  }

  async function act(item: CompanyKnowledgeRow, action: 'approve' | 'revoke' | 'delete') {
    if (!companyId) return;
    const prompt = action === 'approve'
      ? '内容、出所、対象、期限を確認し、この会社情報を承認しますか？'
      : action === 'revoke' ? '承認を取り消し、以後の検索対象から除外しますか？' : 'この下書き・記録を完全に削除しますか？';
    if (!window.confirm(prompt)) return;
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      const response = action === 'delete'
        ? await fetch(`/api/admin/company-knowledge/${item.id}?companyId=${encodeURIComponent(companyId)}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
        })
        : await fetch(`/api/admin/company-knowledge/${item.id}`, {
          method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyId, action }),
        });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '操作に失敗しました。');
      setMessage(action === 'approve' ? '承認しました。' : action === 'revoke' ? '承認を取り消しました。' : '削除しました。');
      await loadItems();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作に失敗しました。');
    }
  }

  async function verifyTarget(event: FormEvent<HTMLFormElement>, member: TargetMember) {
    event.preventDefault();
    if (!companyId) return;
    const form = new FormData(event.currentTarget);
    if (!window.confirm('確認済みの社内情報に基づいて、この利用者の検索対象職種・等級を登録しますか？')) return;
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      const response = await fetch('/api/admin/company-knowledge/members', {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, userId: member.userId, jobTitle: form.get('jobTitle'), gradeLabel: form.get('gradeLabel'), sourceConfirmed: form.get('sourceConfirmed') === 'on' }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '対象を確認できませんでした。');
      setMessage('確認済み職種・等級を保存しました。');
      await loadItems();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '対象を確認できませんでした。');
    }
  }

  const survey = kind === 'survey_summary' || kind === 'organization_assessment_summary';
  return <AdminGuard><main className="mx-auto max-w-5xl space-y-6 p-6">
    <header>
      <h1 className="text-2xl font-bold">会社ナレッジ管理</h1>
      <p className="mt-2 text-sm text-gray-600">正式方針・人事評価基準・管理者が確認した集計要約を登録します。個人査定、給与、アンケート回答原文、回答者名簿は登録できません。登録データは会社のDBに保持され、期限切れ・取消・削除後は検索対象から外れます。</p>
    </header>
    {message && <p role="status" className="rounded border bg-gray-50 p-3 text-sm">{message}</p>}
    <form onSubmit={submit} className="space-y-4 rounded-lg border bg-white p-5">
      <h2 className="text-lg font-semibold">情報を下書き登録</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">情報の種類<select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as CompanyKnowledgeKind)}>
          <option value="official_policy">会社の正式方針</option><option value="evaluation_criteria">人事評価基準</option>
          <option value="survey_summary">社員アンケート集計</option><option value="organization_assessment_summary">組織アセスメント集計</option>
        </select></label>
        <label className="space-y-1 text-sm">トピックID（版を通じて同じ値）<input className={inputClass} name="topicKey" required maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9._-]*" placeholder="evaluation.engineering" /></label>
        <label className="space-y-1 text-sm">名称<input className={inputClass} name="title" required maxLength={200} /></label>
        <label className="space-y-1 text-sm">版番号<input className={inputClass} name="versionNo" type="number" min={1} max={9999} defaultValue={1} required /></label>
        <label className="space-y-1 text-sm">適用開始日<input className={inputClass} name="effectiveFrom" type="date" defaultValue={today} required /></label>
        <label className="space-y-1 text-sm">適用終了日（任意）<input className={inputClass} name="effectiveUntil" type="date" /></label>
        <label className="space-y-1 text-sm">検索期限<input className={inputClass} name="expiresAt" type="date" defaultValue={dateInDays(365)} required /></label>
        <label className="space-y-1 text-sm">出所・文書名<input className={inputClass} name="sourceLabel" required maxLength={250} placeholder="人事制度規程 2026年版" /></label>
        <label className="space-y-1 text-sm md:col-span-2">承認済み要約<textarea className={inputClass} name="summary" rows={4} required maxLength={4000} /></label>
        <label className="space-y-1 text-sm">対象職種（任意、行・読点区切り）<textarea className={inputClass} name="targetJobTitles" rows={2} placeholder="営業部長" /></label>
        <label className="space-y-1 text-sm">対象等級（任意、行・読点区切り）<textarea className={inputClass} name="targetGrades" rows={2} placeholder="G3" /></label>
      </div>
      <fieldset className="space-y-2 text-sm"><legend className="font-semibold">閲覧できる会社メンバー権限</legend>
        {(['admin', 'manager', 'member'] as const).map((role) => <label key={role} className="mr-4 inline-flex gap-2"><input type="checkbox" name="audienceRoles" value={role} defaultChecked={role !== 'member'} />{role}</label>)}
        <p className="text-xs text-gray-500">これは会社メンバー権限の絞り込みです。対象職種・等級も別に照合します。職種・等級は利用者プロフィールの自己申告です。</p>
      </fieldset>
      {survey && <section className="space-y-3 rounded border border-amber-200 bg-amber-50 p-4">
        <h3 className="font-semibold">承認済み集計の記録</h3>
        <p className="text-xs">回答原文・自由記述の個人特定可能な内容・回答者名簿は入力しないでください。個人を特定しうる少数集団の集計も含めず、組織の傾向だけを記録します。</p>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-sm">調査名<input className={inputClass} name="surveyName" required maxLength={200} /></label>
          <label className="space-y-1 text-sm">対象母集団<input className={inputClass} name="targetPopulation" required maxLength={300} /></label>
          <label className="space-y-1 text-sm">実施開始日<input className={inputClass} name="surveyPeriodFrom" type="date" required /></label>
          <label className="space-y-1 text-sm">実施終了日（任意）<input className={inputClass} name="surveyPeriodUntil" type="date" /></label>
          <label className="space-y-1 text-sm">対象母数<input className={inputClass} name="populationCount" type="number" min={0} required /></label>
          <label className="space-y-1 text-sm">回答数<input className={inputClass} name="responseCount" type="number" min={0} required /></label>
          <label className="space-y-1 text-sm">設問（1行1設問）<textarea className={inputClass} name="surveyQuestions" rows={3} required /></label>
          <label className="space-y-1 text-sm">利用範囲<input className={inputClass} name="usageScope" required maxLength={500} placeholder="全社傾向の把握" /></label>
        </div>
        <label className="flex items-start gap-2 text-sm"><input name="aggregateConfirmed" type="checkbox" required />原文・回答者名簿・個人査定・給与情報を含まない、管理者確認済み集計だけであることを確認しました。</label>
      </section>}
      {kind === 'evaluation_criteria' && <p className="text-sm text-amber-800">個人別の評価結果や給与情報は登録できません。対象職種または等級を指定してください。</p>}
      <button disabled={saving} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? '登録中…' : '下書きを登録'}</button>
    </form>
    <section className="space-y-3 rounded-lg border bg-white p-5">
      <h2 className="text-lg font-semibold">検索対象者の職種・等級を確認</h2>
      <p className="text-sm text-gray-600">利用者が自己申告した職種・等級は、それだけでは対象検索に使いません。社内で確認した情報をここで登録すると、対象条件に合う承認済み情報だけをその利用者へ検索します。利用者がプロフィールの職種・等級を変更すると、確認状態は解除されます。</p>
      {members.map((member) => <form key={member.userId} onSubmit={(event) => void verifyTarget(event, member)} className="grid gap-3 border-t pt-3 md:grid-cols-[minmax(0,1fr)_1fr_1fr_auto] md:items-end">
        <div className="text-xs"><div className="font-medium">{member.userId}</div><div className="text-gray-500">{member.role} · {member.knowledge_target_verified_at ? '確認済み' : '未確認'}</div></div>
        <label className="space-y-1 text-xs">確認した職種<input className={inputClass} name="jobTitle" defaultValue={member.job_title ?? ''} maxLength={100} /></label>
        <label className="space-y-1 text-xs">確認した等級<input className={inputClass} name="gradeLabel" defaultValue={member.grade_label ?? ''} maxLength={80} /></label>
        <div className="space-y-2"><label className="flex gap-1 text-xs"><input name="sourceConfirmed" type="checkbox" required />社内の確認済み情報を照合</label><button className="rounded border px-3 py-2 text-xs">対象を保存</button></div>
      </form>)}
      {members.length === 0 && !loading && <p className="text-sm text-gray-500">会社メンバーが見つかりません。</p>}
    </section>
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">登録済みの版</h2>
      {loading ? <p>読み込み中…</p> : items.length === 0 ? <p className="text-sm text-gray-500">登録はありません。</p> : items.map((item) => <article key={item.id} className="space-y-2 rounded-lg border bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{item.title}（v{item.version_no}）</h3><p className="text-xs text-gray-600">{item.kind} · {item.source_label} · {item.effective_from}〜{item.effective_until ?? '終了日なし'} · 期限 {new Date(item.expires_at).toLocaleDateString()}</p></div><span className="rounded bg-gray-100 px-2 py-1 text-xs">{item.approval_status}</span></div>
        <p className="whitespace-pre-wrap text-sm">{item.summary}</p>
        {(item.kind === 'survey_summary' || item.kind === 'organization_assessment_summary') && <p className="text-xs text-gray-600">調査: {item.survey_name} · {item.survey_period_from}〜{item.survey_period_until ?? ''} · {item.response_count}/{item.population_count}件 · 利用範囲: {item.usage_scope}</p>}
        <div className="flex gap-2">{item.approval_status === 'draft' && <button onClick={() => void act(item, 'approve')} className="rounded border px-3 py-1 text-sm">承認</button>}{item.approval_status === 'approved' && <button onClick={() => void act(item, 'revoke')} className="rounded border px-3 py-1 text-sm">承認取消</button>}<button onClick={() => void act(item, 'delete')} className="rounded border border-red-300 px-3 py-1 text-sm text-red-700">削除</button></div>
      </article>)}
    </section>
  </main></AdminGuard>;
}
