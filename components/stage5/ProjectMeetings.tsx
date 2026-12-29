'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase } from '@/utils/supabase/client';
import { aiFetch } from '@/utils/aiFetch';
import { useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';
import {
  emptyMeetingMinutes, projectMeetingDate, projectMeetingMinutes,
  type ProjectMeeting, type ProjectMeetingMinutes, type ProjectMeetingScope,
} from '@/lib/stage5/projectMeetings';

type Props = ProjectMeetingScope & {
  onHelpRequest: (text: string) => void;
  onDirtyChange: (dirty: boolean) => void;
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
  ['helpRequest', '他部署への協力依頼案'],
] as const;

async function meetingHeaders(): Promise<HeadersInit> {
  const token = (await supabase.auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('ログイン状態を確認してください。');
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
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

export function ProjectMeetings({ companyId, strategyId, departmentId, projectId, onHelpRequest, onDirtyChange, feedback }: Props) {
  const scope = useMemo(() => ({ companyId, strategyId, departmentId, projectId }), [companyId, strategyId, departmentId, projectId]);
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

  const setActive = (value: ProjectMeeting) => {
    active.current = value;
    setMeeting(value);
  };

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const headers = await meetingHeaders();
        const response = await fetch(`${endpoint}?${new URLSearchParams(scope)}`, {
          headers, cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error('議事録を読み込めませんでした。');
        const body = await response.json();
        if (controller.signal.aborted) return;
        setDrafts(body.drafts ?? []);
        setPublished(body.published ?? []);
        setMoreHistory(body.hasMore === true);
        const allowed = body.canManage === true;
        setCanManage(allowed);
        // Restore the latest accessible record without persisting a new blank meeting.
        const initial: ProjectMeeting | null = (allowed ? body.drafts?.[0] : null)
          ?? body.published?.[0] ?? (allowed ? newMeeting() : null);
        active.current = initial;
        setMeeting(initial);
        setSaved(initial);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : '議事録を読み込めませんでした。');
      }
    })();
    return () => { mounted.current = false; controller.abort(); };
  }, [scope]);

  useEffect(() => {
    onDirtyChange(Boolean(dirty));
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      onDirtyChange(false);
    };
  }, [dirty, onDirtyChange]);

  const open = (value: ProjectMeeting) => {
    if (pending.current === 'save') return;
    if (dirty && !window.confirm('未保存の会議メモがあります。この会議を閉じますか？')) return;
    viewingVersion.current += 1;
    setActive(value);
    setSaved(value);
    setGenerated(null);
    setError('');
    setNotice('');
  };

  const start = () => open(newMeeting());

  const loadHistory = async () => {
    if (loadingHistory) return;
    setLoadingHistory(true);
    setError('');
    const page = historyPage + 1;
    try {
      const query = new URLSearchParams({ ...scope, historyPage: String(page) });
      const response = await fetch(`${endpoint}?${query}`, { headers: await meetingHeaders(), cache: 'no-store' });
      if (!response.ok) throw new Error('議事録を読み込めませんでした。');
      const body = await response.json() as { published: ProjectMeeting[]; hasMore: boolean };
      if (!mounted.current) return;
      setPublished((previous) => [...previous, ...body.published.filter((row) => !previous.some((old) => old.id === row.id))]);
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
      const response = await fetch(`${endpoint}/participants?${query}`, { headers: await meetingHeaders(), cache: 'no-store' });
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
    if (!canManage || pending.current || request?.status !== 'draft' || !request.notes?.trim()) return false;
    const requestedView = viewingVersion.current;
    pending.current = 'generate';
    setBusy('generate');
    setError('');
    setNotice('');
    setGenerated(null);
    try {
      const response = await aiFetch({ kind: 'stage5.meetingMinutes', label: '議事録案を作成しています…' }, `${endpoint}/generate`, {
        method: 'POST', headers: await meetingHeaders(), body: JSON.stringify({ ...scope, notes: request.notes }),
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
        setActive({ ...latest, minutes });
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
  }, [canManage, scope]);

  useEffect(() => {
    if (!canManage || meeting?.status !== 'draft') return;
    const capture = {
      target: scope,
      note: (value: string) => {
        const current = active.current;
        if (current?.status !== 'draft' || pending.current === 'save') return false;
        const notes = [current.notes, value.trim()].filter(Boolean).join('\n');
        if (!value.trim() || notes.length > 16_000) return false;
        setActive({ ...current, notes });
        return true;
      },
      generate,
    };
    const store = useSelectedProjectStore.getState();
    store.setMeetingCapture(capture);
    return () => {
      if (useSelectedProjectStore.getState().meetingCapture === capture) store.setMeetingCapture(null);
    };
  }, [canManage, generate, meeting?.id, meeting?.status, scope]);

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
        method: 'POST', headers: await meetingHeaders(),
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
      if (!mounted.current || active.current?.id !== request.id) return;
      setActive(row);
      setSaved(row);
      if (row.status === 'published') {
        setDrafts((previous) => previous.filter((old) => old.id !== row.id));
        setPublished((previous) => [row, ...previous.filter((old) => old.id !== row.id)]
          .sort((a, b) => b.meeting_date.localeCompare(a.meeting_date)));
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
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4" aria-label="プロジェクトミーティング">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-zinc-900">プロジェクトミーティング</h3>
        {canManage && <button type="button" className={button} disabled={busy === 'save'} onClick={start}>新しいミーティング</button>}
      </div>
      {[...drafts, ...published].length > 0 && (
        <div aria-label="議事録の履歴" className="flex flex-wrap gap-2">
          {[...drafts, ...published].map((row) => (
            <button key={row.id} type="button" className={button} disabled={busy === 'save'} onClick={() => open(row)}>
              {row.meeting_date}・{row.status === 'draft' ? '下書き' : '議事録'}
            </button>
          ))}
          {moreHistory && <button type="button" className={button} disabled={loadingHistory} onClick={() => void loadHistory()}>過去の議事録をさらに表示</button>}
        </div>
      )}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      {notice && <p className="text-sm text-zinc-700" role="status">{notice}</p>}
      {!meeting && !error && <p className="text-sm text-zinc-600">閲覧できる議事録はありません。</p>}
      {meeting && (
        <div className="space-y-3">
          <p className="text-xs text-zinc-600" role="status">{status}</p>
          <label className="block text-sm">開催日
            <input type="date" value={meeting.meeting_date} disabled={readonly} className={input}
              onChange={(event) => setActive({ ...meeting, meeting_date: event.target.value })} />
          </label>
          <label className="block text-sm">参加者（氏名の記録）
            <input value={meeting.participants} maxLength={1000} readOnly={readonly} className={input}
              onChange={(event) => setActive({ ...meeting, participants: event.target.value })} />
          </label>
          {meeting.status === 'draft' && (
            <>
              <label className="block text-sm">会議メモ
                <textarea value={meeting.notes ?? ''} maxLength={16_000} rows={3} readOnly={readonly} className={input}
                  onChange={(event) => setActive({ ...meeting, notes: event.target.value })} />
              </label>
              <p className="text-xs text-zinc-600">右側のAI経営コンサルタントに「会議メモ：」と付けて発言すると、ここに追記されます。「議事録をまとめて」で議事録案を作れます。通常の相談は会議メモに入りません。</p>
              <button type="button" className={button} disabled={!!busy || !meeting.notes?.trim()} onClick={() => void generate()}>
                {busy === 'generate' ? '作成中…' : '議事録を作る'}
              </button>
            </>
          )}
          {generated && (
            <div className="rounded-lg bg-zinc-50 p-3">
              <p className="whitespace-pre-wrap text-sm">{fields.map(([key, label]) => `${label}\n${generated[key] || '—'}`).join('\n\n')}</p>
              <button type="button" className={button} onClick={() => { setActive({ ...meeting, minutes: generated }); setGenerated(null); }}>議事録案を反映する</button>
            </div>
          )}
          {fields.map(([key, label]) => (
            <label key={key} className="block text-sm">{label}
              <textarea value={meeting.minutes[key]} maxLength={key === 'helpRequest' ? 1200 : 3500} rows={2} readOnly={readonly} className={input}
                onChange={(event) => setActive({ ...meeting, minutes: { ...meeting.minutes, [key]: event.target.value } })} />
            </label>
          ))}
          {meeting.minutes.helpRequest && (
            <button type="button" className={button} onClick={() => onHelpRequest(meeting.minutes.helpRequest)}>協力依頼を共有欄に下書き</button>
          )}
          {meeting.status === 'draft' && (
            <div className="space-y-2 border-t border-zinc-200 pt-3">
              <p className="text-xs text-zinc-700">確定版は施策の担当者・権限を持つ管理者や管理職・選択した共有先が閲覧できます。</p>
              {candidates === null && <button type="button" className={button} disabled={loadingCandidates} onClick={() => void loadParticipants(0)}>共有先を選ぶ</button>}
              {candidates !== null && (
                <fieldset className="max-h-40 space-y-1 overflow-y-auto" disabled={readonly}>
                  <legend className="text-xs font-medium">共有先（社内アカウント）</legend>
                  {candidates.map((candidate) => (
                    <label key={candidate.id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={meeting.participant_ids.includes(candidate.id)} className="!w-auto"
                        disabled={!meeting.participant_ids.includes(candidate.id) && meeting.participant_ids.length >= 50}
                        onChange={(event) => setActive({ ...meeting, participant_ids: event.target.checked
                          ? [...meeting.participant_ids, candidate.id] : meeting.participant_ids.filter((id) => id !== candidate.id) })} />
                      {candidate.name}
                    </label>
                  ))}
                  {moreCandidates && <button type="button" className={button} disabled={loadingCandidates} onClick={() => void loadParticipants(candidatePage + 1)}>さらに表示</button>}
                </fieldset>
              )}
              {meeting.participant_ids.length > 0 && <p className="text-xs text-zinc-600">追加の共有先 {meeting.participant_ids.length}名</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={!!busy} onClick={() => void save(false)}>下書き保存</button>
                <button type="button" className={primary} disabled={!!busy || ![meeting.minutes.progress, meeting.minutes.decisions, meeting.minutes.nextActions].some((value) => value.trim())}
                  onClick={() => void save(true)}>議事録を確定・共有</button>
              </div>
            </div>
          )}
        </div>
      )}
      {feedback && <div className="border-t border-zinc-200 pt-3">{feedback}</div>}
    </section>
  );
}
