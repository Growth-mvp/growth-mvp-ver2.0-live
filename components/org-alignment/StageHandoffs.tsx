'use client';

import { useCallback, useEffect, useState } from 'react';
import { safeGetSession } from '@/utils/supabase/client';
import { stageHandoffHref, stageHandoffNames, topicHandoffHref } from '@/lib/orgAlignment/stageHandoff';
import { dispositionLabels, stage3Dispositions } from '@/lib/orgAlignment/stageHandoff';
import type { HandoffDisposition, HandoffProject, HandoffStage, StageHandoff } from '@/lib/orgAlignment/stageHandoff';

type HandoffResponse = {
  candidates: StageHandoff[];
  projects?: HandoffProject[];
  canSend?: boolean;
  canAdopt?: boolean;
};

type DispositionForm = { id: string; choice: HandoffDisposition; reason: string; owner: string; dueDate: string };

const button = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 disabled:opacity-50';
const primaryButton = 'rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50';
const dateLabel = (value: string | null) => (value ? value.slice(0, 10).replace(/-/g, '/') : '');
const isCurrent = (item: StageHandoff) => item.source_published_at === item.org_alignment_shared_topics.published_at;

function useHandoffs(query: string) {
  const [data, setData] = useState<HandoffResponse>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useCallback(async (body?: object, signal?: AbortSignal) => {
    const { ok, data: auth } = await safeGetSession();
    if (!ok || !auth?.session?.access_token) throw new Error('再ログインしてください。');
    const res = await fetch(`/api/org-alignment/stage-handoffs?${query}`, {
      method: body ? 'POST' : 'GET', signal,
      headers: { Authorization: `Bearer ${auth.session.access_token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || '反映候補を取得できませんでした。');
    return result;
  }, [query]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setPending(true);
    setError('');
    try {
      const result = await request(undefined, signal);
      if (!signal?.aborted) setData(result);
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : '反映候補を取得できませんでした。');
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }, [request]);

  useEffect(() => {
    const abort = new AbortController();
    void refresh(abort.signal);
    return () => abort.abort();
  }, [refresh]);

  const update = async (body: object, message: string): Promise<boolean> => {
    if (pending) return false;
    setPending(true);
    setError('');
    setNotice('');
    try {
      await request(body);
      setNotice(message);
      await refresh();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '反映候補を保存できませんでした。');
      return false;
    } finally {
      setPending(false);
    }
  };

  return { data, pending, error, notice, refresh, update };
}

export function TopicHandoffs({ companyId, topicId, publishedAt }: { companyId: string; topicId: string; publishedAt: string }) {
  const query = new URLSearchParams({ companyId, topicId }).toString();
  const { data, pending, error, notice, update } = useHandoffs(query);
  if (!error && !notice && !data?.canSend && !data?.candidates.length) return null;
  return (
    <section className="space-y-2 border-t border-slate-200 pt-4" aria-label="戦略・実行計画への反映">
      <h5 className="font-bold">戦略・実行計画への反映</h5>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
      {(['stage3', 'stage4'] as const).map((stage) => {
        const candidate = data?.candidates.find((item) => item.target_stage === stage);
        const destination = candidate?.adopted_destination;
        if (!candidate && !data?.canSend) return null;
        return (
          <div key={stage} className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-semibold">{stageHandoffNames[stage]}</span>
            {candidate?.status === 'closed' && isCurrent(candidate) && candidate.disposition ? (
              <div className="space-y-1">
                <p>対応結果：{dispositionLabels[candidate.disposition]}</p>
                {candidate.disposition_reason && <p className="whitespace-pre-wrap text-slate-700">判断理由・対応内容：{candidate.disposition_reason}</p>}
                {candidate.disposition_owner && <p className="text-slate-600">担当 {candidate.disposition_owner}{candidate.disposition_due_date && ` ／ 期限 ${dateLabel(candidate.disposition_due_date)}`}</p>}
                {candidate.decided_at && <p className="text-slate-600">対応決定日 {dateLabel(candidate.decided_at)}</p>}
                {data?.canSend && (
                  <button type="button" disabled={pending} className={button} onClick={() => void update(
                    { action: 'reopen', candidateId: candidate.id, stage, publishedAt }, `${stageHandoffNames[stage]}の候補を再検討に戻しました。`,
                  )}>再検討に戻す</button>
                )}
              </div>
            ) : candidate && destination ? (
              <a href={stageHandoffHref(stage, candidate.id, destination)} className="text-accent-ink underline">
                採用済み · {destination.departmentName} ／ {destination.projectTitle}
              </a>
            ) : candidate && isCurrent(candidate) ? (
              <a href={stageHandoffHref(stage, candidate.id)} className="text-accent-ink underline">送信済みの候補を開く</a>
            ) : data?.canSend ? (
              <button type="button" disabled={pending} className={button} onClick={() => void update(
                { action: 'send', topicId, stage, publishedAt }, `${stageHandoffNames[stage]}に候補を送りました。`,
              )}>
                {candidate ? '最新版を送り直す' : '反映候補を送る'}
              </button>
            ) : <span className="text-slate-600">最新版の送信待ち</span>}
          </div>
        );
      })}
    </section>
  );
}

export function StageHandoffInbox({ companyId, strategyId, stage, selectedCandidateId, onPrepareProject, refreshKey }: {
  companyId: string;
  strategyId: string;
  stage: HandoffStage;
  selectedCandidateId: string | null;
  onPrepareProject?: (candidate: StageHandoff) => void;
  refreshKey?: number;
}) {
  const query = new URLSearchParams({ companyId, strategyId, stage, ...(selectedCandidateId ? { candidateId: selectedCandidateId } : {}) }).toString();
  const { data, pending, error, notice, refresh, update } = useHandoffs(query);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [dispositionForm, setDispositionForm] = useState<DispositionForm | null>(null);
  useEffect(() => {
    if (refreshKey) void refresh();
  }, [refreshKey, refresh]);
  if (!selectedCandidateId && !error && !data?.candidates.length) return null;
  const candidates = data?.candidates ?? [];
  const dispositionTarget = dispositionForm ? candidates.find((item) => item.id === dispositionForm.id) : undefined;
  const saveDisposition = async (target: StageHandoff, form: DispositionForm) => {
    const saved = await update({ action: 'dispose', candidateId: target.id, stage, disposition: form.choice,
      reason: form.reason, owner: form.owner || null, dueDate: form.dueDate || null, publishedAt: target.source_published_at },
    '対応結果を記録しました。');
    if (saved) setDispositionForm(null);
  };
  return (
    <section id="stage-handoffs" className="scroll-mt-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-5" aria-label="全社論点からの反映候補">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-slate-950">全社論点からの反映候補</h2>
        <button type="button" className={button} disabled={pending} onClick={() => void refresh()}>保存先を更新</button>
      </div>
      {pending && <p role="status" className="text-sm text-slate-600">確認しています…</p>}
      {error && !dispositionForm && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {dispositionForm && dispositionTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form aria-label={stage === 'stage3' ? 'プロジェクト化しない' : '実行計画に反映しない'}
            className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 text-sm"
            onSubmit={(event) => { event.preventDefault(); void saveDisposition(dispositionTarget, dispositionForm); }}>
            <h3 className="font-bold text-slate-950">{stage === 'stage3' ? 'プロジェクト化しない' : '実行計画に反映しない'}</h3>
            <p className="font-semibold text-slate-800">{dispositionTarget.title}</p>
            {error && <p role="alert" className="text-red-700">{error}</p>}
            {stage === 'stage3' && (
              <fieldset className="grid gap-2">
                <legend className="mb-1 font-semibold">対応方法（必須）</legend>
                {stage3Dispositions.map((option) => (
                  <label key={option} className="flex items-center gap-2">
                    <input type="radio" name="disposition" value={option} checked={dispositionForm.choice === option}
                      onChange={() => setDispositionForm({ ...dispositionForm, choice: option })} />
                    {dispositionLabels[option]}
                  </label>
                ))}
              </fieldset>
            )}
            <label className="grid gap-1">
              判断理由・対応内容（必須）
              <textarea required rows={3} maxLength={2000} className="rounded-lg border border-slate-300 px-2 py-1.5" value={dispositionForm.reason}
                onChange={(event) => setDispositionForm({ ...dispositionForm, reason: event.target.value })} />
            </label>
            {dispositionForm.choice === 'routine' && (
              <label className="grid gap-1">
                担当者（必須）
                <input required maxLength={200} className="rounded-lg border border-slate-300 px-2 py-1.5" value={dispositionForm.owner}
                  onChange={(event) => setDispositionForm({ ...dispositionForm, owner: event.target.value })} />
              </label>
            )}
            <label className="grid gap-1">
              対応期限（任意）
              <input type="date" className="rounded-lg border border-slate-300 px-2 py-1.5" value={dispositionForm.dueDate}
                onChange={(event) => setDispositionForm({ ...dispositionForm, dueDate: event.target.value })} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className={button} disabled={pending} onClick={() => setDispositionForm(null)}>キャンセル</button>
              <button type="submit" className={primaryButton} disabled={pending}>対応結果を確定する</button>
            </div>
          </form>
        </div>
      )}
      {!pending && selectedCandidateId && !candidates.some((item) => item.id === selectedCandidateId) && (
        <p className="text-sm text-slate-600">指定された候補は、この画面では表示できません。</p>
      )}
      {candidates.map((item) => {
        const selected = data?.projects?.find((project) => project.projectId === choices[item.id]);
        const current = isCurrent(item);
        return (
          <article key={item.id} className={`space-y-2 rounded-xl border p-4 text-sm ${item.id === selectedCandidateId ? 'border-accent/50 bg-accent-soft' : 'border-slate-200'}`}>
            <a href={topicHandoffHref(item.shared_topic_id)} className="text-accent-ink underline">元の論点 · {item.org_alignment_shared_topics.title}</a>
            <h3 className="font-semibold text-slate-950">{item.title}</h3>
            <p className="whitespace-pre-wrap text-slate-700">{item.summary}</p>
            {item.owner && <p className="text-slate-600">担当 {item.owner} ／ 期限 {item.due_date}</p>}
            {item.adopted_destination ? (
              <p className="font-semibold text-emerald-800">採用先 · {item.adopted_destination.departmentName} ／ {item.adopted_destination.projectTitle}</p>
            ) : !current ? (
              <p className="text-slate-600">論点が更新されました。管理者が最新版を送り直すと採用できます。</p>
            ) : data?.canAdopt ? (
              <>
                <p className="text-slate-600">
                  {stage === 'stage3' ? '通常の手順でプロジェクトを編集・確定してから、保存先を選んでください。'
                    : '通常の手順で実行計画を保存してから、保存先を選んでください。'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {onPrepareProject && <button type="button" disabled={pending} className={button} onClick={() => onPrepareProject(item)}>新規プロジェクトにする</button>}
                  <button type="button" className={button} disabled={pending} onClick={() => setDispositionForm({
                    id: item.id, choice: stage === 'stage3' ? 'settled' : 'not_reflected', reason: '', owner: '', dueDate: '',
                  })}>{stage === 'stage3' ? 'プロジェクト化しない' : '実行計画に反映しない'}</button>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid gap-1">
                    採用先のプロジェクト
                    <select className="rounded-lg border border-slate-300 bg-white px-2 py-1.5" value={selected?.projectId ?? ''} disabled={pending}
                      onChange={(event) => { setChoices((prev) => ({ ...prev, [item.id]: event.target.value })); setConfirmId(null); }}>
                      <option value="">選択してください</option>
                      {data.projects?.map((project) => <option key={project.projectId} value={project.projectId}>{project.departmentName} ／ {project.projectTitle}</option>)}
                    </select>
                  </label>
                  {stage === 'stage4' && selected && <a className="text-accent-ink underline" href={stageHandoffHref(stage, item.id, selected)}>実行計画を開く</a>}
                  <button type="button" className={button} disabled={pending || !selected?.canLink} onClick={() => setConfirmId(item.id)}>採用先を確認</button>
                </div>
                {selected && !selected.canLink && <p className="text-slate-600">このプロジェクトの実行計画を保存すると採用先にできます。</p>}
                {selected?.canLink && confirmId === item.id && (
                  <div className="space-y-2 rounded-lg border border-slate-300 bg-white p-3">
                    <p>「{selected.departmentName} ／ {selected.projectTitle}」を、この論点の採用先として記録します。</p>
                    <button type="button" className={button} disabled={pending} onClick={() => void update({ action: 'adopt', candidateId: item.id,
                      stage, strategyId, projectId: selected.projectId, publishedAt: item.source_published_at }, '全社論点の採用先を記録しました。')}>採用先を記録する</button>
                  </div>
                )}
              </>
            ) : <p className="text-slate-600">管理者・管理職が採用先を記録します。</p>}
          </article>
        );
      })}
    </section>
  );
}
