'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase } from '@/utils/supabase/client';
import { aiFetch } from '@/utils/aiFetch';
import { downloadPlanPdf } from '@/lib/plans/export/downloadPlanPdf';
import type { PlanExportDocument } from '@/lib/plans/export/planExportDocument';
import { useSelectedProjectStore, type MeetingCapture } from '@/lib/stage5/selectedProjectStore';
import {
  emptyMeetingMinutes, projectMeetingDate, projectMeetingMinutes,
  type ProjectMeeting, type ProjectMeetingMinutes, type ProjectMeetingScope,
} from '@/lib/stage5/projectMeetings';

type Props = ProjectMeetingScope & {
  onHelpRequest: (text: string) => void;
  userId: string;
  companyName?: string;
  departmentName?: string;
  projectTitle?: string;
  onPublishedChange?: (rows: ProjectMeeting[]) => void;
  sharedMeetingToOpenId?: string | null;
  feedback?: ReactNode;
};
type Candidate = { id: string; name: string };
const endpoint = '/api/stage5/project-meetings';
const input = 'mt-1 w-full rounded-lg border border-zinc-200 bg-white p-2 text-sm';
const button = 'rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm disabled:opacity-50';
const primary = 'rounded-lg bg-accent-action px-3 py-2 text-sm text-white disabled:opacity-50';
const fields = [
  ['progress', '進捗・課題'],
  ['decisions', '決定事項'],
  ['nextActions', '次回までにやること（担当・期限）'],
  ['helpRequest', '他部門への協力依頼案'],
] as const;

async function meetingHeaders(userId: string): Promise<HeadersInit> {
  const { session } = (await supabase.auth.getSession()).data;
  if (!session?.access_token || session.user.id !== userId) throw new Error('ログイン状態を確認してください。');
  return { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' };
}

function sameInput(a: ProjectMeeting | null, b: ProjectMeeting): boolean {
  return a?.id === b.id && a.meeting_date === b.meeting_date &&
    a.participants === b.participants && a.notes === b.notes &&
    JSON.stringify(a.participant_ids) === JSON.stringify(b.participant_ids) &&
    JSON.stringify(a.minutes) === JSON.stringify(b.minutes);
}

function newMeeting(): ProjectMeeting {
  return {
    id: crypto.randomUUID(), meeting_date: projectMeetingDate(), participants: '', participant_ids: [],
    notes: '', minutes: { ...emptyMeetingMinutes }, version: 0, status: 'draft', updated_at: '',
  };
}

// Recover unsaved edits in this tab, keyed by account and project. The server is
// written only by the explicit draft/save actions.
const localFallback = new Map<string, ProjectMeeting[]>();

function readLocalDrafts(key: string): ProjectMeeting[] {
  try {
    const rows = localFallback.get(key) ?? JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function writeLocalDrafts(key: string, drafts: ProjectMeeting[]): boolean {
  try {
    if (drafts.length) sessionStorage.setItem(key, JSON.stringify(drafts));
    else sessionStorage.removeItem(key);
    localFallback.delete(key);
    return true;
  } catch {
    localFallback.set(key, drafts);
    return false;
  }
}

function stopCapture(capture: MeetingCapture | null) {
  const store = useSelectedProjectStore.getState();
  if (capture && store.meetingCapture === capture) store.setMeetingCapture(null);
}

export function ProjectMeetings({ companyId, strategyId, departmentId, projectId, userId, onHelpRequest, companyName = '', departmentName = '', projectTitle = '', onPublishedChange, sharedMeetingToOpenId, feedback }: Props) {
  const scope = useMemo(() => ({ companyId, strategyId, departmentId, projectId }), [companyId, strategyId, departmentId, projectId]);
  const localKey = 'stage5-meeting-drafts:' + JSON.stringify([userId, companyId, strategyId, departmentId, projectId]);
  const [localDrafts, setLocalDrafts] = useState<ProjectMeeting[]>([]);
  const [localRecoveryFailed, setLocalRecoveryFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const ownedCapture = useRef<MeetingCapture | null>(null);
  const capture = useSelectedProjectStore((state) => state.meetingCapture);
  const inMeeting = capture !== null && capture === ownedCapture.current;
  const [published, setPublished] = useState<ProjectMeeting[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [moreHistory, setMoreHistory] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [drafts, setDrafts] = useState<ProjectMeeting[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [meeting, setMeeting] = useState<ProjectMeeting | null>(null);
  const active = useRef<ProjectMeeting | null>(null);
  const viewingVersion = useRef(0);
  const [saved, setSaved] = useState<ProjectMeeting | null>(null);
  const [generated, setGenerated] = useState<ProjectMeetingMinutes | null>(null);
  const [busy, setBusy] = useState<'generate' | 'save' | null>(null);
  const pending = useRef<'generate' | 'save' | null>(null);
  const mounted = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [moreCandidates, setMoreCandidates] = useState(false);
  const [candidatePage, setCandidatePage] = useState(0);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const dirty = meeting?.status === 'draft' && !sameInput(saved, meeting);

  const remember = useCallback((value: ProjectMeeting, keep: boolean) => {
    const previous = readLocalDrafts(localKey);
    const existing = previous.find((row) => row.id === value.id);
    if (!keep && (!existing || !sameInput(existing, value) || existing.version !== value.version)) return;
    const others = previous.filter((row) => row.id !== value.id);
    const next = keep ? [value, ...others] : others;
    const recovered = writeLocalDrafts(localKey, next);
    if (mounted.current) {
      setLocalDrafts(next);
      setLocalRecoveryFailed(!recovered && next.length > 0);
    }
  }, [localKey]);

  const setActive = useCallback((value: ProjectMeeting) => {
    active.current = value;
    setMeeting(value);
  }, []);

  const edit = useCallback((value: ProjectMeeting) => {
    remember(value, true);
    setActive(value);
  }, [remember, setActive]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const headers = await meetingHeaders(userId);
        const response = await fetch(`${endpoint}?${new URLSearchParams(scope)}`, {
          headers, cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error('議事録を読み込めませんでした。');
        const body = await response.json();
        if (controller.signal.aborted) return;
        setDrafts(body.drafts ?? []);
        setPublished(body.published ?? []);
        onPublishedChange?.(body.published ?? []);
        setMoreHistory(body.hasMore === true);
        const allowed = body.canManage === true;
        setCanManage(allowed);
        const recovered = allowed ? readLocalDrafts(localKey) : [];
        const local = recovered.filter((row) => !body.published?.some((item: ProjectMeeting) => item.id === row.id) &&
          !body.drafts?.some((item: ProjectMeeting) => item.version > row.version && sameInput(item, row)));
        if (local.length !== recovered.length) writeLocalDrafts(localKey, local);
        setLocalDrafts(local);
        setLocalRecoveryFailed(allowed && localFallback.has(localKey));
        const initial: ProjectMeeting | null = body.published?.[0] ?? local[0] ?? (allowed ? body.drafts?.[0] : null) ?? null;
        active.current = initial;
        setMeeting(initial);
        setSaved(body.drafts?.find((row: ProjectMeeting) => row.id === initial?.id) ?? null);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '議事録を読み込めませんでした。');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      mounted.current = false;
      stopCapture(ownedCapture.current);
      controller.abort();
    };
  }, [localKey, scope, userId]);

  useEffect(() => {
    if (!localRecoveryFailed) return;
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [localRecoveryFailed]);

  const open = (value: ProjectMeeting) => {
    if (pending.current === 'save') return;
    stopCapture(ownedCapture.current);
    viewingVersion.current += 1;
    setActive(value);
    setSaved(drafts.find((row) => row.id === value.id) ?? null);
    setGenerated(null);
    setError('');
    setNotice('');
  };

  useEffect(() => {
    if (!sharedMeetingToOpenId) return;
    const row = published.find((item) => item.id === sharedMeetingToOpenId);
    if (row) open(row);
  // `open` closes over the current draft list and is intentionally invoked only for a changed selected ID.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedMeetingToOpenId, published]);

  const start = () => {
    const current = active.current;
    const value = current?.status === 'draft' && !Object.values(current.minutes).some(Boolean) ? current : newMeeting();
    if (value !== current) open(value);
    const next: MeetingCapture = {
      target: scope,
      userId,
      note: (text) => {
        const draft = active.current;
        if (!mounted.current || useSelectedProjectStore.getState().meetingCapture !== next ||
          draft?.id !== value.id || draft.status !== 'draft' || pending.current) return false;
        const notes = [draft.notes, text.trim()].filter(Boolean).join('\n');
        if (!text.trim() || notes.length > 16_000) return false;
        edit({ ...draft, notes });
        return true;
      },
    };
    ownedCapture.current = next;
    useSelectedProjectStore.getState().setMeetingCapture(next);
  };

  const loadHistory = async () => {
    if (loadingHistory) return;
    setLoadingHistory(true);
    setError('');
    const page = historyPage + 1;
    try {
      const query = new URLSearchParams({ ...scope, historyPage: String(page) });
      const response = await fetch(`${endpoint}?${query}`, { headers: await meetingHeaders(userId), cache: 'no-store' });
      if (!response.ok) throw new Error('議事録を読み込めませんでした。');
      const body = await response.json() as { published: ProjectMeeting[]; hasMore: boolean };
      if (!mounted.current) return;
      setPublished((previous) => [...previous, ...body.published.filter((row) => !previous.some((old) => old.id === row.id))]);
      onPublishedChange?.([...published, ...body.published.filter((row) => !published.some((old) => old.id === row.id))]);
      setHistoryPage(page);
      setMoreHistory(body.hasMore === true);
    } catch {
      if (mounted.current) setError('議事録を読み込めませんでした。');
    } finally {
      if (mounted.current) setLoadingHistory(false);
    }
  };

  const loadParticipants = async (page: number) => {
    if (loadingCandidates) return;
    setLoadingCandidates(true);
    setError('');
    try {
      const query = new URLSearchParams({ ...scope, page: String(page) });
      const response = await fetch(`${endpoint}/participants?${query}`, { headers: await meetingHeaders(userId), cache: 'no-store' });
      if (!response.ok) throw new Error('共有先を読み込めませんでした。');
      const result = await response.json() as { candidates: Candidate[]; hasMore: boolean };
      if (!mounted.current) return;
      setCandidates((previous) => [...(page > 0 ? previous ?? [] : []), ...result.candidates]);
      setCandidatePage(page);
      setMoreCandidates(result.hasMore);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '共有先を読み込めませんでした。');
    } finally {
      if (mounted.current) setLoadingCandidates(false);
    }
  };

  const generate = useCallback(async () => {
    const request = active.current;
    if (!canManage || pending.current || request?.status !== 'draft') return false;
    stopCapture(ownedCapture.current);
    if (!request.notes?.trim()) return false;
    const requestedView = viewingVersion.current;
    pending.current = 'generate';
    setBusy('generate');
    setError('');
    setNotice('');
    setGenerated(null);
    try {
      const response = await aiFetch({ kind: 'stage5.meetingMinutes', label: '議事録案を作成しています…' }, `${endpoint}/generate`, {
        method: 'POST', headers: await meetingHeaders(userId), body: JSON.stringify({ ...scope, notes: request.notes }),
      });
      if (!response.ok) throw new Error('議事録案を作成できませんでした。会議メモは残っています。');
      const result = await response.json();
      const minutes = projectMeetingMinutes.parse(result.minutes);
      const latest = active.current;
      if (!mounted.current || requestedView !== viewingVersion.current || request.id !== latest?.id) return false;
      if (request.notes !== latest.notes) {
        setNotice('会議メモが変わりました。最新のメモから議事録を作り直してください。');
        return false;
      }
      if (JSON.stringify(latest.minutes) !== JSON.stringify(emptyMeetingMinutes)) {
        setGenerated(minutes);
        setNotice('議事録案を作成しました。編集中の議事録に反映するか選べます。');
      } else {
        edit({ ...latest, minutes });
        setNotice('議事録案を入力しました。内容を確認して保存してください。');
      }
      return true;
    } catch {
      if (mounted.current && active.current?.id === request.id) setError('議事録案を作成できませんでした。会議メモは残っています。');
      return false;
    } finally {
      pending.current = null;
      if (mounted.current) setBusy(null);
    }
  }, [canManage, edit, scope, userId]);

  const save = async (publish: boolean) => {
    const request = active.current;
    if (!canManage || pending.current || request?.status !== 'draft') return;
    if (publish && !window.confirm('議事録を確定し、施策の担当者・権限を持つ管理者や管理職・選択した共有先に共有しますか？')) return;
    pending.current = 'save';
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: await meetingHeaders(userId),
        body: JSON.stringify({
          ...scope, meetingId: request.id, expectedVersion: request.version, meetingDate: request.meeting_date,
          participants: request.participants, participantIds: request.participant_ids, notes: request.notes ?? '',
          minutes: request.minutes, status: publish ? 'published' : 'draft',
        }),
      });
      if (!response.ok) throw new Error(response.status === 409
        ? '別の画面で保存された可能性があります。入力を控えたうえで一覧を読み直してください。'
        : '保存できませんでした。入力内容は残っています。');
      const { meeting: row } = await response.json() as { meeting: ProjectMeeting };
      remember(request, false);
      if (!mounted.current || active.current?.id !== request.id) return;
      setActive(row);
      setSaved(row);
      if (row.status === 'published') {
        stopCapture(ownedCapture.current);
        setDrafts((previous) => previous.filter((old) => old.id !== row.id));
        setPublished((previous) => [row, ...previous.filter((old) => old.id !== row.id)]
          .sort((a, b) => b.meeting_date.localeCompare(a.meeting_date) || b.updated_at.localeCompare(a.updated_at)));
        onPublishedChange?.([row, ...published.filter((old) => old.id !== row.id)]
          .sort((a, b) => b.meeting_date.localeCompare(a.meeting_date) || b.updated_at.localeCompare(a.updated_at)));
      } else {
        setDrafts((previous) => [row, ...previous.filter((old) => old.id !== row.id)]);
      }
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '保存できませんでした。');
    } finally {
      pending.current = null;
      if (mounted.current) setBusy(null);
    }
  };

  const status = busy === 'save' ? '保存中' : meeting?.status === 'published' ? '確定済み'
    : dirty || meeting?.version === 0 ? '未保存' : meeting ? `下書き保存済み ${new Date(meeting.updated_at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}` : '';
  const readonly = meeting?.status === 'published' || busy === 'save';
  const hasMinutes = meeting && Object.values(meeting.minutes).some(Boolean);
  const history = [...published, ...localDrafts, ...drafts.filter((row) => !localDrafts.some((local) => local.id === row.id))];
  const downloadMinutes = async (row: ProjectMeeting) => {
    const sections: Array<[keyof ProjectMeetingMinutes, string]> = [
      ['progress', '1. 進捗・課題'], ['decisions', '2. 決定事項'],
      ['nextActions', '3. 次回までにやること（担当・実施事項・期限）'],
      ['helpRequest', '4. 他部門への協力依頼'], ['nextMeeting', '5. 次回ミーティング'],
    ];
    const blocks: PlanExportDocument['blocks'] = [
      { type: 'heading', level: 1, runs: [{ text: 'プロジェクトミーティング議事録' }] },
      { type: 'paragraph', runs: [{ text: `会社名：${companyName || '—'}\n部門名：${departmentName || '—'}\nプロジェクト名：${projectTitle || '—'}\n開催日：${row.meeting_date}\n参加者：${row.participants || '—'}` }] },
    ];
    for (const [key, label] of sections) {
      const value = row.minutes?.[key] ?? '';
      if (!value.trim()) continue;
      blocks.push({ type: 'heading', level: 2, runs: [{ text: label }] });
      blocks.push({ type: 'list', items: value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => ({ level: 0, ordered: false, runs: [{ text: line.replace(/^[-*・]\s*/, '') }] })) });
    }
    await downloadPlanPdf({ title: `プロジェクトミーティング議事録_${row.meeting_date}`, subtitle: [], theme: 'stage4', blocks }, `議事録_${row.meeting_date}.pdf`);
  };
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4" aria-label="プロジェクトミーティング">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-zinc-900">プロジェクトミーティング</h3>
        {canManage && !inMeeting && <button type="button" className={primary} disabled={!!busy} onClick={start}>ミーティングを始める</button>}
        {inMeeting && <button type="button" className={primary} disabled={!!busy}
          onClick={() => void generate()}>ミーティング終了・議事録作成</button>}
      </div>
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-zinc-600">議事録の履歴・下書き</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {history.map((row) => (
              <button key={row.id} type="button" className={button} disabled={busy === 'save'}
                aria-pressed={row.id === meeting?.id} onClick={() => open(row)}>
                {row.meeting_date}・{row.status === 'published' ? '議事録' : localDrafts.some((item) => item.id === row.id) ? '未保存' : '下書き'}
              </button>
            ))}
            {moreHistory && <button type="button" className={button} disabled={loadingHistory} onClick={() => void loadHistory()}>過去の議事録をさらに表示</button>}
          </div>
        </details>
      )}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      {notice && <p className="text-sm text-zinc-700" role="status">{notice}</p>}
      {localRecoveryFailed && <p className="text-sm text-danger">タブを閉じる前に下書きを保存してください。</p>}
      {!meeting && !error && <p className="text-sm text-zinc-600">{loading ? '議事録を読み込み中…' : '閲覧できる議事録はありません。'}</p>}
      {meeting && (
        <div className="space-y-3">
          <p className="text-xs text-zinc-600" role="status">{status}</p>
          <label className="block text-sm">開催日
            <input type="date" value={meeting.meeting_date} disabled={readonly} className={input}
              onChange={(event) => edit({ ...meeting, meeting_date: event.target.value })} />
          </label>
          <label className="block text-sm">参加者（氏名の記録）
            <input value={meeting.participants} maxLength={1000} readOnly={readonly} className={input}
              onChange={(event) => edit({ ...meeting, participants: event.target.value })} />
          </label>
          {meeting.status === 'draft' && (
            <>
              <label className="block text-sm">会議メモ
                <textarea value={meeting.notes ?? ''} maxLength={16_000} rows={3} readOnly={readonly} className={input}
                  onChange={(event) => edit({ ...meeting, notes: event.target.value })} />
              </label>
              {!inMeeting && (busy === 'generate' || !!meeting.notes?.trim()) && (
                <button type="button" className={button} disabled={!!busy} onClick={() => void generate()}>
                  {busy === 'generate' ? '議事録を作成中…' : hasMinutes ? '議事録を再作成' : '議事録を作成する'}
                </button>
              )}
            </>
          )}
          {generated && (
            <div className="rounded-lg bg-zinc-50 p-3">
              <p className="whitespace-pre-wrap text-sm">{fields.map(([key, label]) => `${label}\n${generated[key] || '—'}`).join('\n\n')}</p>
              <button type="button" className={button} onClick={() => { edit({ ...meeting, minutes: generated }); setGenerated(null); }}>議事録案を反映する</button>
            </div>
          )}
          {(!inMeeting || hasMinutes) && meeting.status === 'published' ? (
            <article className="space-y-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-900" aria-label="確定済み議事録">
              <h4 className="text-lg font-bold text-blue-900">プロジェクトミーティング議事録</h4>
              <p className="whitespace-pre-line text-xs leading-6 text-slate-700">会社名：{companyName || '—'}<br />部門名：{departmentName || '—'}<br />プロジェクト名：{projectTitle || '—'}<br />開催日：{meeting.meeting_date}<br />参加者：{meeting.participants || '—'}</p>
              {fields.map(([key, label], index) => meeting.minutes[key].trim() ? <section key={key}>
                <h5 className="font-semibold text-blue-900">{index + 1}. {label}</h5>
                <ul className="mt-1 list-disc space-y-1 pl-5">{meeting.minutes[key].split(/\r?\n/).map((line, i) => line.trim() ? <li key={i}>{line.replace(/^[-*・]\s*/, '')}</li> : null)}</ul>
              </section> : null)}
              {meeting.minutes.nextMeeting?.trim() && <section><h5 className="font-semibold text-blue-900">5. 次回ミーティング</h5><ul className="mt-1 list-disc pl-5"><li>{meeting.minutes.nextMeeting}</li></ul></section>}
              <button type="button" className={button} onClick={() => void downloadMinutes(meeting).catch(() => setError('PDFを作成できませんでした。もう一度お試しください。'))}>PDFをダウンロード</button>
            </article>
          ) : (!inMeeting || hasMinutes) && [...fields, ['nextMeeting', '次回ミーティング（日時・議題）'] as const].map(([key, label]) => (
            <label key={key} className="block text-sm">{label}
              <textarea value={meeting.minutes[key] ?? ''} maxLength={key === 'helpRequest' || key === 'nextMeeting' ? 1200 : 3500} rows={key === 'nextActions' ? 4 : 2} readOnly={readonly} className={input}
                onChange={(event) => edit({ ...meeting, minutes: { ...meeting.minutes, [key]: event.target.value } })} />
            </label>
          ))}
          {meeting.minutes.helpRequest && (
            <button type="button" className={button} onClick={() => onHelpRequest(meeting.minutes.helpRequest)}>協力依頼を共有欄に下書き</button>
          )}
          {meeting.status === 'draft' && (
            <div className="space-y-2 border-t border-zinc-200 pt-3">
              {!inMeeting && hasMinutes && <>
              <p className="text-xs text-zinc-700">確定版は施策の担当者・権限を持つ管理者や管理職・選択した共有先が閲覧できます。</p>
              {candidates === null && <button type="button" className={button} disabled={loadingCandidates} onClick={() => void loadParticipants(0)}>共有先を選ぶ</button>}
              {candidates !== null && (
                <fieldset className="max-h-40 space-y-1 overflow-y-auto" disabled={readonly}>
                  <legend className="text-xs font-medium">共有先（社内アカウント）</legend>
                  {candidates.map((candidate) => (
                    <label key={candidate.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={meeting.participant_ids.includes(candidate.id)} className="!w-auto"
                        disabled={!meeting.participant_ids.includes(candidate.id) && meeting.participant_ids.length >= 50}
                        onChange={(event) => edit({ ...meeting, participant_ids: event.target.checked
                          ? [...meeting.participant_ids, candidate.id] : meeting.participant_ids.filter((id) => id !== candidate.id) })} />
                      {candidate.name}
                    </label>
                  ))}
                  {moreCandidates && <button type="button" className={button} disabled={loadingCandidates} onClick={() => void loadParticipants(candidatePage + 1)}>さらに表示</button>}
                </fieldset>
              )}
              {meeting.participant_ids.length > 0 && <p className="text-xs text-zinc-600">追加の共有先 {meeting.participant_ids.length}名</p>}
              </>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={!!busy} onClick={() => void save(false)}>下書き保存</button>
                {!inMeeting && hasMinutes && <button type="button" className={primary} disabled={!!busy || ![meeting.minutes.progress, meeting.minutes.decisions, meeting.minutes.nextActions].some((value) => value.trim())}
                  onClick={() => void save(true)}>議事録を確定・共有</button>}
              </div>
            </div>
          )}
        </div>
      )}
      {feedback && <div className="border-t border-zinc-200 pt-3">{feedback}</div>}
    </section>
  );
}
