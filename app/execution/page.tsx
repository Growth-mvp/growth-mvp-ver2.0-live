// /app/execution/page.tsx
'use client';
import StrategyGuard from '@/app/StrategyGuard';
import { isProjectStopped } from '@/lib/cascade/projectLifecycle';
import { aiFetch } from '@/utils/aiFetch';
import { AiProcessingBar } from '@/components/ui/AiProcessingStatus';
import { actualMaxYmOf, actualMonthRefusal, isListedOnExecution } from '@/lib/stage5/stoppedActuals';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { useStrategyStore, type StrategyState } from '@/store/strategyStore';
import ProjectCard from '@/components/execution/ProjectCard';
import { ExecutionHeader } from '@/components/stage5/ExecutionHeader';
import { EmptyExecutionMessage } from '@/components/stage5/EmptyExecutionMessage';
import { EmptyPyramidMessage } from '@/components/stage5/EmptyPyramidMessage';
import { ProjectPlanSection } from '@/components/stage5/ProjectPlanSection';
import { useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';
import { appendDraftText, isSameDraftTarget } from '@/lib/stage5/consultDraft';
import { RecordMenu, type RecordMenuItem } from '@/components/stage5/RecordMenu';
import { canEditRecord, recordKindOf } from '@/lib/stage5/recordActions';
import { okrService } from '@/services/okrService';
import type { StartedPlanView } from '@/lib/stage5/startedPlans';
import { saveProgressLog } from '@/utils/supabase/strategy';
import { createPendingInsert, createSingleFlight, insertProgressRowOnce, toAssistProgress, type SavedProgressRow } from '@/lib/stage5/progressSave';
import { applyWorkProgressToDepartments } from '@/lib/stage5/partialStrategyWrite';
import { isUuidLike, normalizeObjectiveKey, resolveExistingDbOkrId, type OkrReadDeps } from '@/lib/stage5/resolveDbOkr';
import { buildProgressLogMetadata, embedMetadata } from '@/utils/execution/metadata';
import { supabase } from '@/utils/supabase/client';
import { useUserStore } from '@/store/userStore';
import { X, Send, Clock, CheckCircle2, BookOpen, Building2 } from 'lucide-react';
import { useAccess } from '@/utils/access';
import { hardResetForCompanySwitch } from '@/utils/resetAll';
import { loadAndHydrate } from '@/utils/loader';
import { debugLog } from '@/utils/debug';
import { useAutoSave } from '@/hooks/useAutoSave';
import type { Department, Project as ProjectStrict, OKR as OKRStrict } from '@/types/strategy';
import { AutoResizeTextarea } from '@/components/ui/AutoResizeTextarea';
import { ActualRegistrationSection, type FinanceActualRecordResult, type KrRecordResult, type RegistrationConsultView } from '@/components/stage5/ActualRegistrationSection';
import { useConsultFocus } from '@/hooks/useConsultFocus';
import { CONSULT_DRAFT_MAX, consultExecItems, consultText, type ConsultActionRow } from '@/lib/stage5/consultFocusItems';
import { financeActualItemsOf, type FinanceActualChange, type FinanceActualItem } from '@/lib/stage5/financeActuals';
import { writeFinanceActualBatch } from '@/lib/stage5/financeActualStore';
import { planActualProjectsOf, type PlanActualItem } from '@/utils/stage6/planActualComparison';
import { saveKrActualAt } from '@/lib/stage5/krActualSave';
import type { KRStructured, KrActual } from '@/types/strategy';
import { stage5NextActionLine } from '@/lib/nextAction';
import { ProjectMeetings } from '@/components/stage5/ProjectMeetings';

const NO_KRS: KRStructured[] = [];

const DEBUG = process.env.NEXT_PUBLIC_DEBUG_HYDRATE === '1';

type Tone = 'blue' | 'emerald' | 'violet';
const deptTone = (di: number): Tone => (di % 3 === 0 ? 'blue' : di % 3 === 1 ? 'emerald' : 'violet');

// ---- helpers (execution page) ----
/** Remove internal metadata prefix like "__META__{...}" from stored progress_logs.content */
const stripMetadata = (content: string): string => {
  const s = (content ?? '').toString();
  // If metadata is prepended as first line: "__META__{...}"
  return s.replace(/^__META__.*(?:\r?\n)?/m, '').trim();
};

const isLocalLogId = (id?: string) => String(id ?? '').startsWith('local-');

const okrReadDeps: OkrReadDeps = {
  findOkrById: async (id) => {
    const { data, error } = await supabase.from('okrs').select('id').eq('id', id).maybeSingle();
    return !error && data?.id ? String(data.id).trim() : null;
  },
  listProjectOkrs: async (scope) => {
    const { data, error } = await supabase
      .from('okrs')
      .select('id, objective, project_id, department_id, strategy_id, updated_at, created_at, is_deleted')
      .eq('company_id', scope.companyId)
      .eq('strategy_id', scope.strategyId)
      .eq('project_id', scope.projectId)
      .eq('is_deleted', false)
      .order('updated_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false, nullsFirst: false })
      .limit(10);
    return !error && Array.isArray(data) ? data : null;
  },
};

const fetchOwnProgressRow = async (id: string, userId: string) => {
  const { data, error } = await supabase
    .from('progress_logs')
    .select('id, user_id, company_id, okr_id, created_at, content, score, status')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();
  return { data: data as SavedProgressRow | null, error };
};
const toEpochMs = (value?: string) => {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
};


const toneToDot = (t: Tone) => (t === 'blue' ? 'bg-accent-action' : t === 'emerald' ? 'bg-bluegray' : 'bg-bluegray-deep');

/* =========================
 * ユーティリティ
 * ======================= */
const toStrictOKR = (okr: any): OKRStrict => ({
  objective: String(okr?.objective ?? ''),
  keyResults: Array.isArray(okr?.keyResults) ? okr.keyResults.map((k: any) => String(k)) : [],
  owner: okr?.owner ? String(okr.owner) : undefined,
});

// okrsV2 を潰さないため、title だけ正規化して残りは元projを活かす
const toStrictProject = (proj: any): ProjectStrict => {
  const allOkrs = Array.isArray(proj?.okrs) ? proj.okrs : [];
  // ★ Approach A: DB-backed OKRs のみを使用（snapshot OKRs を除外）
  const dbBackedOkrs = allOkrs.filter((o: any) => {
    return o?.id && String(o.id).length >= 36;
  });
  const okrsToUse = dbBackedOkrs.length > 0 ? dbBackedOkrs : allOkrs;
  return {
    title: String(proj?.title ?? proj?.name ?? ''),
    okrs: okrsToUse.map(toStrictOKR),
  };
};

// OKRを一意に指す軽量ID（DB主キーではなく"ログ紐づけ用キー"）
const okrKey = (d: number, p: number, o: number, okr?: any) => {
  if (okr && typeof okr.id === 'string' && okr.id.trim()) {
    return okr.id;
  }
  // Fallback only - should be rare after Step 1
  if (process.env.NODE_ENV === 'development') {
    console.warn('[okrKey] Using index fallback for okr:', { d, p, o });
  }
  return `okr-${d}-${p}-${o}`;
};

const normalizeProjectTitleKey = (s?: string): string =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[　]+/g, ' ')
    .toLowerCase();

const pickFirstUuid = (...values: any[]): string | undefined => {
  for (const v of values) {
    if (isUuidLike(v)) return v.trim();
  }
  return undefined;
};

/**
 * progress_logs.okr_id に保存してよい「DBの okrs.id」を推定
 * UI用 id とは分ける
 */
const resolveProgressOkrId = (okr?: any): string | undefined => {
  if (!okr || typeof okr !== 'object') return undefined;

  return pickFirstUuid(
    okr?.dbOkrId,
    okr?.db_okr_id,
    okr?.okrDbId,
    okr?.okr_db_id,
    okr?.okrId,
    okr?.okr_id,
    okr?.id,
  );
};

/** [object Object] を防ぐ：ストーリーが「章オブジェクト配列」でも「文字列」でも描画できるようにする */
const normalizeStoryToText = (input: any): string => {
  if (!input) return '';
  if (typeof input === 'string') return input;

  if (Array.isArray(input)) {
    return input
      .map((x) => {
        if (!x) return '';
        if (typeof x === 'string') return x;

        const title = String(x.title ?? x.chapterTitle ?? x.heading ?? x.name ?? '').trim();
        const body = x.body ?? x.content ?? x.text ?? x.summary ?? x.value ?? '';

        const bodyText =
          typeof body === 'string'
            ? body
            : Array.isArray(body)
              ? body.filter(Boolean).join('\n')
              : body
                ? String(body)
                : '';

        const t = title ? `## ${title}\n` : '';
        return (t + bodyText).trim();
      })
      .filter((s) => s.trim())
      .join('\n\n');
  }

  if (typeof input === 'object') {
    const title = String(input.title ?? input.chapterTitle ?? input.heading ?? input.name ?? '').trim();
    const body = input.body ?? input.content ?? input.text ?? input.summary ?? input.value ?? '';
    const bodyText =
      typeof body === 'string'
        ? body
        : Array.isArray(body)
          ? body.filter(Boolean).join('\n')
          : body
            ? String(body)
            : '';
    return `${title ? `## ${title}\n` : ''}${bodyText}`.trim();
  }

  return String(input);
};

/* =========================
 * progress_logs ロード用型（content 版）
 * ======================= */
type LogRow = {
  id?: string;
  created_at?: string;
  content?: string | null;
  score?: number | null;
  status?: string | null;
  user_id?: string | null;
};

type SelectedExecutionItem = {
  deptName: string;
  projectTitle: string;
  objective: string;
  keyResults: string[];
  dbOkrId?: string;
  resolvedDbOkrId?: string;
  displayOkrId?: string;
  mapHit?: boolean;
  okrId: string;
  progressOkrId?: string;
  strategyId?: string;
  departmentId?: string;
  projectId?: string;
  companyId?: string;
  krIds?: string[];
  di?: number;
  pi?: number;
};

/* =========================
 * 共通：モーダルシェル（Agent Dock 干渉対策込み）
 * ======================= */
function ModalShell(props: {
  open: boolean;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  width?: string; // CSS width value
  onClose: () => void;
  children: ReactNode;
}) {
  const { open, title, subtitle, icon, width, onClose, children } = props;

  // Agent Dock 右スペースとの干渉対策
  const [agentDockPx, setAgentDockPx] = useState(0);
  useEffect(() => {
    const readVar = () => {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--agent-dock-w').trim();
      const m = v.match(/(\d+(?:\.\d+)?)\s*px/i);
      setAgentDockPx(m ? Number(m[1]) : 0);
    };
    readVar();
    window.addEventListener('resize', readVar);
    const ro = 'ResizeObserver' in window ? new ResizeObserver(readVar) : null;
    ro?.observe(document.documentElement);
    return () => {
      window.removeEventListener('resize', readVar);
      ro?.disconnect();
    };
  }, []);

  if (!open) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed top-0 left-0 bottom-0 right-0 z-40 bg-black/25 backdrop-blur-sm"
        style={{ paddingRight: agentDockPx }}
        onClick={onClose}
      />
      {/* Modal */}
      <div
        role="dialog"
        aria-modal="true"
        className="fixed z-50 overflow-hidden rounded-3xl border border-black/10 bg-white/92 shadow-2xl backdrop-blur-xl"
        style={{
          width: width ?? 'clamp(560px, 60vw, 980px)',
          maxHeight: '88vh',
          left: `calc(50% - ${agentDockPx / 2}px)`,
          top: '50%',
          transform: 'translate(-50%, -50%)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-black/10 bg-white/80 px-6 py-4 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-2xl border border-black/10 bg-white shadow-sm">
              {icon}
            </div>
            <div className="space-y-0.5">
              <div className="text-[11px] text-gray-500 tracking-wide">{subtitle ?? ''}</div>
              <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-2xl border border-black/10 bg-white px-2 py-2 text-gray-700 hover:bg-gray-50"
            type="button"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[calc(88vh-64px)] overflow-y-auto">{children}</div>
      </div>
    </>
  );
}

/* =========================
 * ExecPanel（実行支援モーダル）
 * ======================= */
function ExecPanel(props: {
  open: boolean;
  onClose: () => void;
  onMeetingDirtyChange: (dirty: boolean) => void;
  userId?: string;
  deptName: string;
  projectTitle: string;
  objective: string;
  keyResults: string[];
  // ===== TASK 3: dbOkrId と displayOkrId を追加 =====
  dbOkrId?: string; // ← DB実 ID（okrs.id UUID）
  resolvedDbOkrId?: string; // ← open時に一意解決した保存用ID
  displayOkrId?: string; // ← 表示用ID
  // ===== TASK 4: map hit フラグ =====
  mapHit?: boolean; // DB map lookup 成功したか
  okrId: string;
  progressOkrId?: string;
  strategyId?: string;
  departmentId?: string;
  projectId?: string;
  companyId?: string;
  krIds?: string[];
  di?: number;
  pi?: number;
  onActivitySaved?: (payload: { okrId: string; at: string }) => void;
  krs?: KRStructured[];
  onRecordKrActual?: (krId: string, actual: KrActual) => KrRecordResult | Promise<KrRecordResult>;
  financeActualItems?: FinanceActualItem[];
  /** 中止した施策の、実績を登録できる最後の年月（YYYY-MM）。中止していなければ null */
  financeActualMaxYm?: string | null;
  financeComparison?: PlanActualItem[];
  fiscalYearEnd?: string;
  financeReadOnly?: boolean;
  onRecordFinanceActual?: (changes: FinanceActualChange[]) => Promise<FinanceActualRecordResult>;
}) {
  const {
    open,
    onClose,
    onMeetingDirtyChange,
    userId,
    deptName,
    projectTitle,
    objective,
    keyResults,
    // ===== TASK 3: dbOkrId と displayOkrId をdestructuring =====
    dbOkrId,
    resolvedDbOkrId,
    displayOkrId,
    // ===== TASK 4: mapHit をdestructuring =====
    mapHit,
    okrId,
    progressOkrId,
    strategyId,
    departmentId,
    projectId,
    companyId,
    krIds,
    di,
    pi,
    onActivitySaved,
  } = props;

  const access = useAccess();
  const canCheckin = !!userId;
  const canFeedback = access.canEditCompany();

  const [progressText, setProgressText] = useState('');
  const [rating, setRating] = useState<number>(0);
  const [helpRequest, setHelpRequest] = useState('');

  const [reviewScore, setReviewScore] = useState<number>(0);
  const [reviewText, setReviewText] = useState('');

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string>('');
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [editingLogId, setEditingLogId] = useState<string | null>(null);
  const [editingKind, setEditingKind] = useState<'checkin' | 'feedback' | null>(null);
  const [deletingLogId, setDeletingLogId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareDraft, setShareDraft] = useState('');
  const [shareEditHelp, setShareEditHelp] = useState('');
  const [sharedLogs, setSharedLogs] = useState<LogRow[]>([]);
  const shareSectionRef = useRef<HTMLElement | null>(null);
  const feedbackSectionRef = useRef<HTMLElement | null>(null);
  const shareEditing = editingKind === 'checkin' && !!editingLogId;
  const saveLockRef = useRef(createSingleFlight());
  const pendingInsertRef = useRef(createPendingInsert());
  const [startedPlan, setStartedPlan] = useState<StartedPlanView | null>(null);
  const [anchoredOkrId, setAnchoredOkrId] = useState('');
  const workProgressPct = useStrategyStore((st: any) =>
    typeof di === 'number' && typeof pi === 'number' ? st.departments?.[di]?.projects?.[pi]?.workProgressPct : undefined,
  ) as number | undefined;

  // AI相談用のstate
  const [executionAiLoading, setExecutionAiLoading] = useState(false);
  const [executionAiError, setExecutionAiError] = useState<string | null>(null);
  const [executionAiResult, setExecutionAiResult] = useState<{
    directAnswer?: string;
    summary: string;
    issues: string[];
    nextActions: string[];
    supportDraft: string;
    reviewSignal: string;
  } | null>(null);

  // 相談の文脈用：実施事項の表示中の進捗・実績登録フォームの入力状態（画面の値を写すだけ。保存はしない）
  const [actionConsultRows, setActionConsultRows] = useState<ConsultActionRow[]>([]);
  const [registrationConsult, setRegistrationConsult] = useState<RegistrationConsultView | null>(null);

  // Store から score を取得
  const getScoreFromStore = () => {
    const scores = useStrategyStore.getState().okrTargetScores ?? {};
    return scores[okrId] ?? 0;
  };

  const progressLogOkrId = progressOkrId?.trim() || '';
  const effectiveDbOkrId = useMemo(
    () => String(anchoredOkrId || (resolvedDbOkrId ?? dbOkrId ?? '')).trim(),
    [anchoredOkrId, resolvedDbOkrId, dbOkrId]
  );
  const [resolvedProgressOkrId, setResolvedProgressOkrId] = useState<string>(effectiveDbOkrId);

  useEffect(() => {
    setResolvedProgressOkrId((prev) => {
      if (prev === effectiveDbOkrId) return prev;
      return effectiveDbOkrId;
    });
  }, [effectiveDbOkrId]);

  const [aiLogRefresh, setAiLogRefresh] = useState(0);
  useEffect(() => {
    const refresh = () => setAiLogRefresh((n) => n + 1);
    window.addEventListener('growth:stage5-log-updated', refresh);
    return () => window.removeEventListener('growth:stage5-log-updated', refresh);
  }, []);
  // 履歴ロード（content / score / status 版）
  useEffect(() => {
    const loadLogs = async () => {
      if (!open || !userId || !resolvedProgressOkrId) return;
      setLoadingLogs(true);
      try {
        const { data, error } = await supabase
          .from('progress_logs')
          .select('id, created_at, content, score, status, user_id')
          .eq('user_id', userId)
          .eq('okr_id', resolvedProgressOkrId)
          .order('created_at', { ascending: false })
          .limit(50);

        if (error) {
          console.warn('[STAGE5-loadLogs] error:', error);
          return;
        }

        if (Array.isArray(data)) {
          // ★ 根本原因②修正：保護ロジック
          // setLogs で既存の 'local-*' ログを保護
          // （修正1-2 で 'local-*' は廃止されたが、念のため保護）
          setLogs((prev) => {
            const localLogs = prev.filter((l) => isLocalLogId(l.id));
            const dbLogs = (data as LogRow[]).filter((d) => !isLocalLogId(d.id));

            console.log('[STAGE5-loadLogs-sync]', {
              dbLogsCount: dbLogs.length,
              localLogsCount: localLogs.length,
              timestamp: new Date().toISOString(),
            });

            // DB logs を優先、local logs は補助
            return [...dbLogs, ...localLogs].sort((a, b) =>
              toEpochMs(b.created_at) - toEpochMs(a.created_at)
            );
          });
        }
      } finally {
        setLoadingLogs(false);
      }
    };
    loadLogs();
  }, [open, userId, resolvedProgressOkrId, aiLogRefresh]);

  // モーダル open 時に store から score を初期化
  useEffect(() => {
    if (!open || !okrId) return;
    const storedScore = getScoreFromStore();
    console.log('[STAGE5-modal-open] okrId:', okrId, 'storedScore:', storedScore);
    setRating(storedScore);
    setReviewScore(storedScore);
  }, [open, okrId]);

  // 対象プロジェクト・OKR変更時に入力state・AI stateをクリア
  useEffect(() => {
    if (!open) return;

    setProgressText('');
    setHelpRequest('');
    setReviewText('');
    setEditingLogId(null);
    setEditingKind(null);
    setNotice('');

    setExecutionAiResult(null);
    setExecutionAiError(null);
    setExecutionAiLoading(false);
  }, [
    open,
    okrId,
    projectId,
    departmentId,
  ]);

  const cancelFeedbackEdit = useCallback(() => {
    setEditingLogId(null);
    setEditingKind(null);
    setReviewText('');
  }, []);

  const cancelShareEdit = useCallback(() => {
    setEditingLogId(null);
    setEditingKind(null);
    setShareDraft('');
    setShareEditHelp('');
    setShareOpen(false);
  }, []);

  const startEditingCheckin = useCallback((row: LogRow) => {
    const { memo, help } = splitContent(stripMetadata(row.content ?? ''));
    if (editingKind === 'feedback') cancelFeedbackEdit();
    setEditingLogId(String(row.id ?? ''));
    setEditingKind('checkin');
    setShareDraft(memo);
    setShareEditHelp(help);
    setShareOpen(true);
    setNotice('編集中です。保存すると上書きされます。');
    window.setTimeout(() => shareSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
  }, [editingKind, cancelFeedbackEdit]);

  const startEditingFeedback = useCallback((row: LogRow) => {
    if (editingKind === 'checkin') cancelShareEdit();
    setEditingLogId(String(row.id ?? ''));
    setEditingKind('feedback');
    setReviewText(feedbackBody({ ...row, content: stripMetadata(row.content ?? '') }));
    setNotice('編集中です。保存すると上書きされます。');
    window.setTimeout(() => feedbackSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
  }, [editingKind, cancelShareEdit]);

  const onDeleteLog = useCallback(async (row: LogRow) => {
    const rowId = String(row.id ?? '').trim();
    if (!rowId || deletingLogId || saving) return;

    const kind = recordKindOf(stripMetadata(row.content ?? ''));
    if (!canEditRecord({ kind, rowUserId: row.user_id, viewerUserId: userId, canFeedback })) {
      setNotice('⚠️ この記録を削除する権限がありません。');
      return;
    }

    const ok = window.confirm(
      kind === 'feedback'
        ? 'このフィードバックを削除します。元に戻せません。よろしいですか？'
        : 'この投稿を削除します。社内の共有記録とトップ画面の表示からも消えます。元に戻せません。よろしいですか？',
    );
    if (!ok) return;

    setDeletingLogId(rowId);
    setNotice('');
    try {
      let query = supabase.from('progress_logs').delete().eq('id', rowId);
      if (userId) query = query.eq('user_id', userId);
      if (resolvedProgressOkrId) query = query.eq('okr_id', resolvedProgressOkrId);
      const { error } = await query;
      if (error) throw error;

      setLogs((prev) => prev.filter((log) => String(log.id ?? '') !== rowId));
      setSharedLogs((prev) => prev.filter((log) => String(log.id ?? '') !== rowId));
      if (editingLogId === rowId) {
        if (kind === 'feedback') cancelFeedbackEdit();
        else cancelShareEdit();
      }
      setNotice('🗑️ 記録を削除しました');
    } catch (e: any) {
      console.error('[STAGE5-delete-log-error]', e);
      setNotice(`❌ ${e?.message ?? '削除に失敗しました'}`);
    } finally {
      setDeletingLogId(null);
      setTimeout(() => setNotice(''), 3000);
    }
  }, [userId, resolvedProgressOkrId, deletingLogId, saving, editingLogId, canFeedback, cancelFeedbackEdit, cancelShareEdit]);

  // 保存（チェックイン）
  /* 実行開始済みの計画の案件に、活動を記録する先のOKR行が無い場合だけ、保存の操作の中で作る（モーダルを開くだけでは作らない） */
  const anchorProjectOkr = useCallback(async (): Promise<string> => {
    if (!startedPlan || !companyId || !strategyId || !projectId || !departmentId) return '';
    const objective = (projectTitle || startedPlan.projectTitle).trim();
    const resolved = await resolveExistingDbOkrId({ objective, projectId, companyId, strategyId }, { dbOkrMap: {}, cachedRows: [] }, okrReadDeps);
    if (resolved) {
      setAnchoredOkrId(resolved.id);
      return resolved.id;
    }
    const row = await okrService.upsertOkr(
      {
        objective,
        owner_name: startedPlan.responsible || undefined,
        strategy_id: strategyId,
        department_id: departmentId,
        project_id: projectId,
      },
      projectId,
      companyId,
    );
    const id = String(row?.id ?? '').trim();
    if (id) setAnchoredOkrId(id);
    return id;
  }, [startedPlan, companyId, strategyId, projectId, departmentId, projectTitle]);

  const runCheckinSave = useCallback(async (override?: { memo: string; help: string }) => {
    // ===== TASK A: Save 実行直前 - 認証状態ログ =====
    // IMPORTANT: auth.uid と page userId を並べて出力
    const { data: authData } = await supabase.auth.getUser();
    const authUserId = authData?.user?.id ?? null;

    console.log('[STAGE5-save-checkin-auth-check]', {
      'page.userId': userId,
      'auth.uid()': authUserId,
      'match': userId === authUserId,
      'timestamp': new Date().toISOString(),
    });

    console.log('[STAGE5-save-checkin-before] Full context:', {
      selected: { okrId, progressOkrId, resolvedProgressOkrId, departmentId, projectId },
      user: { userId, authUserId, canCheckin, mismatch: userId !== authUserId },
      open,
      progressText: (override ? override.memo : progressText).trim().substring(0, 50),
      helpRequest: (override ? override.help : helpRequest).trim().substring(0, 50),
      rating,
      timestamp: new Date().toISOString(),
    });

    // TASK B: 保存可否判定を auth 基準に修正
    // auth user がなければ保存不可
    if (!authUserId) {
      const msg = '❌ セッションが切れています。再ログインしてください。';
      setNotice(msg);
      console.warn('[STAGE5-save-checkin-blocked] No auth session');
      return;
    }

    // page userId と authUserId が不一致なら保存不可
    if (userId && userId !== authUserId) {
      const msg = '❌ 認証状態が不整合です。再ログインしてください。';
      setNotice(msg);
      console.warn('[STAGE5-save-checkin-blocked] Auth mismatch:', { userId, authUserId });
      return;
    }

    // canCheckin 権限確認
    if (!canCheckin) {
      const msg = '⚠️ この操作には権限が必要です。';
      setNotice(msg);
      console.warn('[STAGE5-save-checkin-blocked] No permission:', { canCheckin });
      return;
    }
    if (!(override ? override.memo : progressText).trim() && !(override ? override.help : helpRequest).trim() && !rating) {
      setNotice('⚠️ いずれかを入力してください。');
      return;
    }
    const okrIdResolved = effectiveDbOkrId || (await anchorProjectOkr());
    if (!okrIdResolved) {
      setNotice('❌ OKRが見つかりません。STAGE4で実行を開始すると、活動を記録できます。');
      return;
    }

    setSaving(true);
    setNotice('');
    try {
      const composed = (override ? override.help : helpRequest).trim()
        ? `${(override ? override.memo : progressText).trim()}\n\n--- Help ---\n${(override ? override.help : helpRequest).trim()}`
        : (override ? override.memo : progressText).trim();

      // ===== 修正 1: dbOkrId のみを使う（fallback なし） =====
      const okrIdForSave = okrIdResolved;

      const metadata = buildProgressLogMetadata({
        companyId: companyId ?? 'unknown',
        deptName: deptName ?? '未名',
        projectTitle: projectTitle ?? '未名',
        okrId: okrIdForSave,
        krIds,
      });

      // ===== TASK 5: dbOkrId 未取得理由を分析 =====
      let dbOkrIdMissingReason = 'unknown';
      if (!effectiveDbOkrId) {
        if (!mapHit) {
          dbOkrIdMissingReason = 'map_key_miss';
        } else {
          dbOkrIdMissingReason = 'mapHit_but_undefined';
        }
      }

      // ===== TASK 1/6: Save 実行時ログ（詳細版） =====
      console.log('[STAGE5-save-checkin-payload]', {
        okrIdForSave, // ← 最優先: dbOkrId または fallback
        dbOkrId: dbOkrId || 'undefined', // ← 初期 map hit のID
        resolvedDbOkrId: resolvedDbOkrId || 'undefined', // ← 保存に使う確定ID
        displayOkrId: okrId, // ← 表示用ID
        mapHit: !!mapHit, // map lookup 成功したか
        dbOkrIdMissing: !effectiveDbOkrId,
        dbOkrIdMissingReason,
        objective,
        userId,
        departmentId,
        projectId,
        companyId,
        contentLength: composed.length,
        rating,
        timestamp: new Date().toISOString(),
      });

      // dbOkrId が無い場合は notice と console.error で詳細を出す
      if (!okrIdResolved) {
        const reason = mapHit ? '（map hit だが値が undefined）' : '（map key miss - DBに OKR が見つかりません）';
        console.error('[STAGE5-save-checkin-warning]', {
          reason,
          mapHit,
          objective,
          projectId,
          departmentId,
          companyId,
          dbOkrId,
        });
      }

      // ===== TASK 1: userId の型を確定 =====
      if (!userId) {
        setNotice('❌ ユーザー情報が不足しています。ページを再読み込みしてください。');
        return;
      }

      const payloadContent = embedMetadata(metadata, composed);

      if (editingLogId && editingKind === 'checkin') {
        const { data, error } = await supabase
          .from('progress_logs')
          .update({
            content: payloadContent,
          })
          .eq('id', editingLogId)
          .eq('user_id', userId)
          .eq('okr_id', okrIdForSave)
          .select('id, created_at, content, score, status')
          .single();
        if (error) throw error;
        if (!data?.id) throw new Error('更新結果を確認できませんでした。');
        setLogs((prev) =>
          prev.map((log) =>
            String(log.id ?? '') === editingLogId
              ? { ...log, content: composed, created_at: data.created_at, score: data.score, status: data.status }
              : log,
          ),
        );
        setNotice('✅ メモを更新しました');
      } else {
        const { id, submission } = pendingInsertRef.current.attempt(
          `checkin|${userId}|${okrIdForSave}|${companyId ?? ''}|${composed}|${rating ?? ''}`,
          () => ({
            userId,
            companyId: companyId ?? '',
            okrId: okrIdForSave,
            content: payloadContent,
            score: rating ?? null,
          }),
        );
        const result = await insertProgressRowOnce(id, submission, {
          insert: (rowId, s) =>
            saveProgressLog({
              userId: s.userId,
              okrId: s.okrId,
              content: s.content,
              score: s.score,
              departmentId: departmentId ?? undefined,
              projectId: projectId ?? undefined,
              companyIdOverride: s.companyId || undefined,
              id: rowId,
            }),
          fetchById: (rowId) => fetchOwnProgressRow(rowId, submission.userId),
        });
        if (!result.ok) {
          if ((result.error as { code?: unknown } | null)?.code === 'ID_CONFLICT') pendingInsertRef.current.settle();
          throw result.error;
        }
        pendingInsertRef.current.settle();
        const savedRow = result.row;
        setLogs((prev) => [
          {
            id: savedRow.id,
            created_at: savedRow.created_at ?? new Date().toISOString(),
            content: composed,
            score: savedRow.score == null ? null : Number(savedRow.score),
            status: savedRow.status ?? null,
            user_id: userId,
          },
          ...prev.filter((l) => !isLocalLogId(l.id)),
        ]);
        setNotice('✅ 記録しました');
      }

      if (!override) {
        setProgressText('');
        setHelpRequest('');
      }
      setEditingLogId(null);
      setEditingKind(null);
    } catch (e: any) {
      // ===== TASK 1-A: エラー詳細ログ =====
      const errorMsg = `code=${e?.code}, message=${e?.message}, status=${e?.status}`;
      console.error('[STAGE5-save-checkin-exception]', errorMsg);
      if (e?.details) console.error('[STAGE5-save-checkin-exception-details]', e.details);
      if (e?.hint) console.error('[STAGE5-save-checkin-exception-hint]', e.hint);

      // Try to provide a more helpful error message
      let displayMsg = '❌ 保存に失敗しました';
      if (e?.code === 'OKR_NOT_FOUND') {
        displayMsg = '❌ OKRが見つかりません（STAGE4で確認してください）';
      } else if (e?.code === '42501' || e?.status === 403) {
        displayMsg = '❌ この操作の権限がありません（管理者に連絡）';
      } else if (e?.message?.includes('companyId')) {
        displayMsg = '❌ company IDの解決に失敗しました';
      } else if (e?.message) {
        displayMsg = `❌ ${e.message.substring(0, 100)}`;
      }
      setNotice(displayMsg);
    } finally {
      setSaving(false);
      setTimeout(() => setNotice(''), 3000);
    }
  }, [canCheckin, userId, dbOkrId, resolvedDbOkrId, effectiveDbOkrId, okrId, progressLogOkrId, resolvedProgressOkrId, progressText, rating, helpRequest, companyId, deptName, projectTitle, krIds, departmentId, projectId, mapHit, displayOkrId, editingLogId, editingKind, anchorProjectOkr]);

  const onShareDraft = useCallback((memo: string) => saveLockRef.current(() => runCheckinSave({ memo, help: shareEditHelp })), [runCheckinSave, shareEditHelp]);

  // AI相談（実行メモを整理）
  const handleAssistExecution = useCallback(async () => {
    if (!progressText.trim()) {
      setExecutionAiError('実行メモが空です。何か書いてください。');
      return;
    }

    setExecutionAiLoading(true);
    setExecutionAiError(null);
    setExecutionAiResult(null);

    try {
      const { data: authData } = await supabase.auth.getUser();
      const authToken = authData?.user?.id ? authData.user : null;

      if (!authToken) {
        setExecutionAiError('認証が必要です。再ログインしてください。');
        return;
      }

      // 認証情報を取得
      const session = await supabase.auth.getSession();
      const accessToken = session.data.session?.access_token;

      if (!accessToken) {
        setExecutionAiError('セッション情報が見つかりません。');
        return;
      }

      const payload = {
        projectTitle: projectTitle ?? undefined,
        departmentName: deptName ?? undefined,
        objective: objective ?? undefined,
        keyResults: Array.isArray(keyResults) && keyResults.length > 0 ? keyResults : undefined,
        progress: toAssistProgress(workProgressPct),
        memo: progressText.trim(),
        supportRequest: helpRequest.trim() || undefined,
      };

      const response = await aiFetch({ kind: 'stage5.assist', label: '実行の相談に対する案を作成しています…' }, '/api/stage5/assist-execution', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json();
        setExecutionAiError(
          errorData.message || 'AI整理に失敗しました。メモの保存は通常通り行えます。'
        );
        return;
      }

      const result = await response.json();

      // エラーフィールドがある場合
      if (result.error) {
        setExecutionAiError(
          'AI整理に失敗しました。メモの保存は通常通り行えます。'
        );
        return;
      }

      setExecutionAiResult(result);
    } catch (e: any) {
      console.error('[assist-execution-error]', e);
      setExecutionAiError(
        'AI整理に失敗しました。メモの保存は通常通り行えます。'
      );
    } finally {
      setExecutionAiLoading(false);
    }
  }, [progressText, helpRequest, projectTitle, deptName, objective, keyResults, workProgressPct]);

  // AI結果をメモに反映
  const appendAiResultToMemo = useCallback(() => {
    if (!executionAiResult) return;

    const aiLines: string[] = [];

    // AIの回答（質問への直接回答）
    if (executionAiResult.directAnswer) {
      aiLines.push('【AIの回答】');
      aiLines.push(executionAiResult.directAnswer);
      aiLines.push('');
    }

    // AIの整理
    aiLines.push('【AIの整理】');
    aiLines.push('状況の要約：');
    aiLines.push(executionAiResult.summary);
    aiLines.push('');

    if (executionAiResult.issues && executionAiResult.issues.length > 0) {
      aiLines.push('想定される課題：');
      executionAiResult.issues.forEach((issue) => aiLines.push(`・${issue}`));
      aiLines.push('');
    }

    if (executionAiResult.nextActions && executionAiResult.nextActions.length > 0) {
      aiLines.push('次の一手：');
      executionAiResult.nextActions.forEach((action) => aiLines.push(`・${action}`));
      aiLines.push('');
    }

    aiLines.push('支援依頼のたたき台：');
    aiLines.push(executionAiResult.supportDraft);
    aiLines.push('');

    aiLines.push('見直しが必要な可能性：');
    aiLines.push(executionAiResult.reviewSignal);

    const aiText = aiLines.join('\n').trim();

    setProgressText((prev) => {
      const current = prev ?? '';
      return current ? `${current}\n\n${aiText}` : aiText;
    });

    // AI結果をクリア（ユーザーがメモに反映したので）
    setExecutionAiResult(null);
    setExecutionAiError(null);
  }, [executionAiResult]);

  // 保存（フィードバック）
  const runFeedbackSave = useCallback(async () => {
    // ===== TASK A: Save 実行直前 - 認証状態ログ =====
    // IMPORTANT: auth.uid と page userId を並べて出力
    const { data: authData } = await supabase.auth.getUser();
    const authUserId = authData?.user?.id ?? null;

    console.log('[STAGE5-save-feedback-auth-check]', {
      'page.userId': userId,
      'auth.uid()': authUserId,
      'match': userId === authUserId,
      'timestamp': new Date().toISOString(),
    });

    console.log('[STAGE5-save-feedback-before] Full context:', {
      selected: { okrId, progressOkrId, resolvedProgressOkrId, departmentId, projectId },
      user: { userId, authUserId, canFeedback, mismatch: userId !== authUserId },
      open,
      reviewText: reviewText.trim().substring(0, 50),
      reviewScore,
      timestamp: new Date().toISOString(),
    });

    // TASK B: 保存可否判定を auth 基準に修正
    // auth user がなければ保存不可
    if (!authUserId) {
      const msg = '❌ セッションが切れています。再ログインしてください。';
      setNotice(msg);
      console.warn('[STAGE5-save-feedback-blocked] No auth session');
      return;
    }

    // page userId と authUserId が不一致なら保存不可
    if (userId && userId !== authUserId) {
      const msg = '❌ 認証状態が不整合です。再ログインしてください。';
      setNotice(msg);
      console.warn('[STAGE5-save-feedback-blocked] Auth mismatch:', { userId, authUserId });
      return;
    }

    // canFeedback 権限確認
    if (!canFeedback) {
      const msg = '⚠️ 会社管理権限（Admin/Manager）が必要です。';
      setNotice(msg);
      console.warn('[STAGE5-save-feedback-blocked] No permission:', { canFeedback });
      return;
    }
    if (!reviewText.trim() && !reviewScore) {
      setNotice('⚠️ いずれかを入力してください。');
      return;
    }
    const okrIdResolved = effectiveDbOkrId || (await anchorProjectOkr());
    if (!okrIdResolved) {
      setNotice('❌ OKRが見つかりません。STAGE4で実行を開始すると、活動を記録できます。');
      return;
    }

    setSaving(true);
    setNotice('');
    try {
      const fbContent = `[FB]\n${reviewText.trim()}`;

      // ===== 修正 1: dbOkrId のみを使う（fallback なし） =====
      const okrIdForSave = okrIdResolved;

      const metadata = buildProgressLogMetadata({
        companyId: companyId ?? 'unknown',
        deptName: deptName ?? '未名',
        projectTitle: projectTitle ?? '未名',
        okrId: okrIdForSave,
        krIds,
      });

      // ===== TASK 5: dbOkrId 未取得理由を分析 =====
      let dbOkrIdMissingReason = 'unknown';
      if (!effectiveDbOkrId) {
        if (!mapHit) {
          dbOkrIdMissingReason = 'map_key_miss';
        } else {
          dbOkrIdMissingReason = 'mapHit_but_undefined';
        }
      }

      // ===== TASK 1/6: Save 実行時ログ（詳細版） =====
      console.log('[STAGE5-save-feedback-payload]', {
        okrIdForSave, // ← 最優先: dbOkrId または fallback
        dbOkrId: dbOkrId || 'undefined', // ← 初期 map hit のID
        resolvedDbOkrId: resolvedDbOkrId || 'undefined', // ← 保存に使う確定ID
        displayOkrId: okrId, // ← 表示用ID
        mapHit: !!mapHit, // map lookup 成功したか
        dbOkrIdMissing: !effectiveDbOkrId,
        dbOkrIdMissingReason,
        objective,
        userId,
        departmentId,
        projectId,
        companyId,
        contentLength: fbContent.length,
        reviewScore,
        timestamp: new Date().toISOString(),
      });

      // dbOkrId が無い場合は notice と console.error で詳細を出す
      if (!okrIdResolved) {
        const reason = mapHit ? '（map hit だが値が undefined）' : '（map key miss - DBに OKR が見つかりません）';
        console.error('[STAGE5-save-feedback-warning]', {
          reason,
          mapHit,
          objective,
          projectId,
          departmentId,
          companyId,
          dbOkrId,
        });
      }

      // ===== TASK 1: userId の型を確定 =====
      if (!userId) {
        setNotice('❌ ユーザー情報が不足しています。ページを再読み込みしてください。');
        return;
      }

      const payloadContent = embedMetadata(metadata, fbContent);

      if (editingLogId && editingKind === 'feedback') {
        const { data, error } = await supabase
          .from('progress_logs')
          .update({
            content: payloadContent,
          })
          .eq('id', editingLogId)
          .eq('user_id', userId)
          .eq('okr_id', okrIdForSave)
          .select('id, created_at, content, score, status')
          .single();
        if (error) throw error;
        if (!data?.id) throw new Error('更新結果を確認できませんでした。');
        setLogs((prev) =>
          prev.map((log) =>
            String(log.id ?? '') === editingLogId
              ? { ...log, content: fbContent, created_at: data.created_at, score: data.score, status: data.status }
              : log,
          ),
        );
        setNotice('✅ フィードバックを更新しました');
      } else {
        const { id, submission } = pendingInsertRef.current.attempt(
          `feedback|${userId}|${okrIdForSave}|${companyId ?? ''}|${fbContent}|${reviewScore ?? ''}`,
          () => ({
            userId,
            companyId: companyId ?? '',
            okrId: okrIdForSave,
            content: payloadContent,
            score: reviewScore ?? null,
          }),
        );
        const result = await insertProgressRowOnce(id, submission, {
          insert: (rowId, s) =>
            saveProgressLog({
              userId: s.userId,
              okrId: s.okrId,
              content: s.content,
              score: s.score,
              departmentId: departmentId ?? undefined,
              projectId: projectId ?? undefined,
              companyIdOverride: s.companyId || undefined,
              id: rowId,
            }),
          fetchById: (rowId) => fetchOwnProgressRow(rowId, submission.userId),
        });
        if (!result.ok) {
          if ((result.error as { code?: unknown } | null)?.code === 'ID_CONFLICT') pendingInsertRef.current.settle();
          throw result.error;
        }
        pendingInsertRef.current.settle();
        const savedRow = result.row;
        setLogs((prev) => [
          {
            id: savedRow.id,
            created_at: savedRow.created_at ?? new Date().toISOString(),
            content: fbContent,
            score: savedRow.score == null ? null : Number(savedRow.score),
            status: savedRow.status ?? null,
            user_id: userId,
          },
          ...prev.filter((l) => !isLocalLogId(l.id)),
        ]);
        setNotice('✅ フィードバックを保存しました');
      }

      setReviewText('');
      setEditingLogId(null);
      setEditingKind(null);
    } catch (e: any) {
      // ===== TASK 1-A: エラー詳細ログ =====
      const errorMsg = `code=${e?.code}, message=${e?.message}, status=${e?.status}`;
      console.error('[STAGE5-save-feedback-exception]', errorMsg);
      if (e?.details) console.error('[STAGE5-save-feedback-exception-details]', e.details);
      if (e?.hint) console.error('[STAGE5-save-feedback-exception-hint]', e.hint);

      // Try to provide a more helpful error message
      let displayMsg = '❌ 保存に失敗しました';
      if (e?.code === 'OKR_NOT_FOUND') {
        displayMsg = '❌ OKRが見つかりません（STAGE4で確認してください）';
      } else if (e?.code === '42501' || e?.status === 403) {
        displayMsg = '❌ この操作の権限がありません（管理者に連絡）';
      } else if (e?.message?.includes('companyId')) {
        displayMsg = '❌ company IDの解決に失敗しました';
      } else if (e?.message) {
        displayMsg = `❌ ${e.message.substring(0, 100)}`;
      }
      setNotice(displayMsg);
    } finally {
      setSaving(false);
      setTimeout(() => setNotice(''), 3000);
    }
  }, [canFeedback, userId, dbOkrId, resolvedDbOkrId, effectiveDbOkrId, okrId, progressLogOkrId, resolvedProgressOkrId, reviewText, reviewScore, companyId, deptName, projectTitle, krIds, departmentId, projectId, mapHit, displayOkrId, editingLogId, editingKind, anchorProjectOkr]);


  const onSaveFeedback = useCallback(() => saveLockRef.current(runFeedbackSave), [runFeedbackSave]);

  const isFeedback = (row: LogRow) => (row.content || '').startsWith('[FB]');
  const feedbackBody = (row: LogRow) => (row.content || '').replace(/^\[FB]\s*\n?/, '').trim();

  // チェックイン時の「支援依頼」分離表示
  const splitContent = (content: string | null | undefined) => {
    if (!content) return { memo: '', help: '' };
    const [memoPart, helpPart] = content.split('\n\n--- Help ---\n');
    return { memo: (memoPart || '').trim(), help: (helpPart || '').trim() };
  };

  const progressHintTemplates = [
    { key: 'issue', label: '困りごと', template: '【いま解くべき課題】\n' },
    { key: 'review', label: '見直したいこと', template: '【見直すべき進め方】\n' },
  ] as const;

  const insertProgressTemplate = useCallback((template: string) => {
    setProgressText((prev) => {
      const current = prev ?? '';
      if (current.includes(template.trim())) return current;
      const normalized = current.trimEnd();
      return normalized ? `${normalized}\n\n${template}` : template;
    });
  }, []);

  // Stage4 確定情報を useStrategyStore から取得
  const { departments } = useStrategyStore();
  const stage4Proj = typeof di === 'number' && typeof pi === 'number'
    ? departments?.[di]?.projects?.[pi]
    : null;

  // 作業進捗率（財務効果・金額とは独立した記録。金額は変えない）

  const projectHypothesis = String(
    (stage4Proj as any)?.projectHypothesis
      ?? (stage4Proj as any)?.hypothesis
      ?? (stage4Proj as any)?.strategicHypothesis
      ?? (stage4Proj as any)?.expectedOutcome
      ?? ''
  ).trim();

  const stage4KpiLabels = Array.isArray((stage4Proj as any)?.okrsV2)
    ? ((stage4Proj as any).okrsV2 as any[])
        .map((kr: any) => String(kr?.label ?? kr?.title ?? '').trim())
        .filter(Boolean)
    : [];

  const requestConsult = useSelectedProjectStore((st) => st.requestConsult);

  // CEOチャットの相談文脈：開いている実行支援（選択中の施策）の画面の内容。閉じている間・施策が特定できない間は登録しない。
  const consultItems = consultExecItems({
    actionRows: actionConsultRows,
    krs: props.krs ?? [],
    financeItems: props.financeActualItems ?? [],
    registration: registrationConsult,
  });
  useConsultFocus(
    'stage5-execution',
    open && projectId
      ? {
          stage: 5,
          section: '実行支援（進捗・実績）',
          ...(deptName.trim() ? { departmentName: consultText(deptName.trim(), 200) } : {}),
          projectId,
          ...(projectTitle.trim() ? { projectTitle: consultText(projectTitle.trim(), 300) } : {}),
          draft: { text: consultText(progressText, CONSULT_DRAFT_MAX), saved: false },
          ...(consultItems.length > 0 ? { items: consultItems } : {}),
        }
      : null,
  );

  useEffect(() => {
    if (notice === '✅ 記録しました' || notice === '✅ メモを更新しました') {
      setShareDraft('');
      setShareEditHelp('');
      setShareOpen(false);
    }
  }, [notice]);

  // AI相談から反映された入力案を、社内共有の入力欄へ追記する（保存はしない）。編集中の投稿には反映しない
  const pendingDraft = useSelectedProjectStore((st) => st.draft);
  const clearPendingDraft = useSelectedProjectStore((st) => st.clearDraft);
  useEffect(() => {
    if (!open || !pendingDraft) return;
    const target = {
      companyId: companyId ?? '',
      strategyId: strategyId ?? '',
      departmentId: departmentId ?? '',
      projectId: projectId ?? '',
    };
    if (!isSameDraftTarget(pendingDraft.target, target)) return;
    clearPendingDraft();
    if (shareEditing) {
      setNotice('編集中の投稿があるため、AIの入力案は反映していません。編集をやめてから反映してください。');
      return;
    }
    setShareOpen(true);
    setShareDraft((prev) => appendDraftText(prev, pendingDraft.text));
    setNotice('AIの入力案を社内共有の入力欄に反映しました。内容を確認し、「社内に共有する」を押すまで保存されません。');
    window.setTimeout(() => shareSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
  }, [open, pendingDraft, companyId, strategyId, departmentId, projectId, shareEditing, clearPendingDraft]);
  useEffect(() => {
    if (!open || !companyId || !resolvedProgressOkrId) {
      setSharedLogs([]);
      return;
    }
    let cancelled = false;
    supabase
      .from('progress_logs')
      .select('id, created_at, content, score, status, user_id')
      .eq('company_id', companyId)
      .eq('okr_id', resolvedProgressOkrId)
      .order('created_at', { ascending: false })
      .limit(20)
      .then(({ data }) => {
        if (!cancelled) setSharedLogs(Array.isArray(data) ? (data as LogRow[]) : []);
      });
    return () => {
      cancelled = true;
    };
  }, [open, companyId, resolvedProgressOkrId, saving, aiLogRefresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  const toggleShare = () => {
    if (!shareOpen) {
      setShareOpen(true);
    } else if (shareEditing) {
      cancelShareEdit();
    } else {
      setShareOpen(false);
    }
  };

  const renderRecordMenu = (row: LogRow) => {
    const kind = recordKindOf(stripMetadata(row.content ?? ''));
    if (!canEditRecord({ kind, rowUserId: row.user_id, viewerUserId: userId, canFeedback })) return null;
    const rowId = String(row.id ?? '');
    const busy = saving || deletingLogId === rowId;
    const items: RecordMenuItem[] = [
      { label: '編集', disabled: busy, onSelect: () => (kind === 'feedback' ? startEditingFeedback(row) : startEditingCheckin(row)) },
      { label: '削除', danger: true, disabled: busy, onSelect: () => void onDeleteLog(row) },
    ];
    return <RecordMenu items={items} />;
  };

  const renderRecordHeader = (row: LogRow) => {
    const fb = recordKindOf(stripMetadata(row.content ?? '')) === 'feedback';
    const own = !!userId && row.user_id === userId;
    const label = fb ? 'フィードバック' : own ? '本人の投稿' : '社員の投稿';
    return (
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-gray-500">
        <span className="flex flex-wrap items-center gap-2">
          <span>{row.created_at ? new Date(row.created_at).toLocaleString() : ''}</span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5">{label}</span>
        </span>
        {renderRecordMenu(row)}
      </div>
    );
  };

  if (!open) return null;
  return (
    <div className="fixed inset-y-0 left-0 right-0 z-30 xl:left-[var(--left-w,0px)] xl:right-[var(--right-w,0px)]">
      <button
        type="button"
        aria-label="実行支援を閉じてピラミッドに戻る"
        onClick={onClose}
        className="absolute inset-0 bg-black/25"
      />
      <div className="pointer-events-none absolute inset-0 flex justify-center overflow-y-auto p-3 md:p-6">
        <section
          aria-label="実行支援"
          className="pointer-events-auto relative my-auto w-full max-w-[980px] space-y-5 rounded-3xl border border-black/10 bg-white p-6 shadow-2xl"
        >
      {/* 見出し：プロジェクト・部門 */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-gray-500">{deptName || '部門未設定'}</div>
          <h2 className="truncate text-lg font-semibold text-gray-900">{projectTitle || '（プロジェクト未設定）'}</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="実行支援パネルを閉じる"
          className="shrink-0 rounded-xl border border-black/10 bg-white px-2.5 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          ✕
        </button>
      </header>

      {process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS === 'true' && companyId && strategyId && departmentId && projectId && userId && (
        <ProjectMeetings
          key={JSON.stringify([userId, companyId, strategyId, departmentId, projectId])}
          companyId={companyId} strategyId={strategyId} departmentId={departmentId} projectId={projectId}
          onDirtyChange={onMeetingDirtyChange}
          onHelpRequest={(text) => {
            setShareOpen(true);
            if (shareEditing) {
              setNotice('編集中の投稿があります。編集を終えてから協力依頼を反映してください。');
              return;
            }
            setShareDraft((old) => appendDraftText(old, text));
            setNotice('協力依頼を下書きしました。内容を確認してから共有してください。');
            window.setTimeout(() => shareSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
          }}
        />
      )}

      {/* 計画：責任者・PDF・今、困っていること・次にやること */}
      <ProjectPlanSection
        companyId={companyId ?? ''}
        strategyId={strategyId ?? ''}
        projectId={projectId ?? ''}
        departmentName={deptName}
        projectTitle={projectTitle}
        userId={userId ?? ''}
        onLoaded={setStartedPlan}
        onActionRowsChange={setActionConsultRows}
      >

      {/* 今、困っていること：右側のAI経営コンサルタントへ、同じ対象で相談する */}
      <section className="rounded-2xl bg-gray-50 p-4">
        <label className="text-sm font-semibold text-gray-800" htmlFor="stage5-problem">
          今、困っていること
        </label>
        <AutoResizeTextarea
          id="stage5-problem"
          minRows={2}
          maxRows={6}
          className="mt-2 w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-sm leading-6 outline-none focus:ring-2 focus:ring-black/10"
          placeholder="例：継続率が伸びない理由がつかめない"
          value={progressText}
          onChange={(e) => setProgressText(e.target.value)}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => requestConsult(progressText.trim())}
            disabled={!progressText.trim()}
            className="rounded-xl bg-accent-action px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:bg-zinc-300"
          >
            AI経営コンサルタントに相談する
          </button>
          <button
            type="button"
            onClick={toggleShare}
            aria-expanded={shareOpen}
            className="rounded-xl border border-black/10 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            社内に協力を求める
          </button>
          <a
            href="/org-transformation"
            className="rounded-xl border border-black/10 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            本音や違和感を相談する
          </a>
        </div>
      </section>

      {/* フィードバック（管理者）：このプロジェクトへの支援。直近の1件を表示し、古い履歴は展開する。保存済みの記録であり、入力中の相談への返信ではない */}
      <section ref={feedbackSectionRef} className="rounded-2xl border border-black/10 bg-white p-4">
        <div className="text-sm font-semibold text-gray-800">フィードバック（管理者）</div>
        <p className="mt-1 text-xs text-gray-500">保存済みの記録です。入力中の「今、困っていること」への返信ではありません。</p>
        {(() => {
          const fbRows = sharedLogs.filter((r) => recordKindOf(stripMetadata(r.content ?? '')) === 'feedback');
          const [latest, ...older] = fbRows;
          return (
            <>
              {latest ? (
                <div className="mt-2 rounded-xl bg-gray-50 p-3 text-sm text-gray-900">
                  {renderRecordHeader(latest)}
                  <div className="whitespace-pre-wrap">{feedbackBody({ ...latest, content: stripMetadata(latest.content ?? '') })}</div>
                </div>
              ) : (
                <p className="mt-2 text-sm text-gray-600">このプロジェクトへのフィードバックはまだありません。</p>
              )}
              {older.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-gray-600">過去のフィードバック（{older.length}件）</summary>
                  <ul className="mt-2 space-y-2">
                    {older.map((r, i) => (
                      <li key={r.id ?? i} className="rounded-xl bg-gray-50 p-3 text-sm text-gray-900">
                        {renderRecordHeader(r)}
                        <div className="whitespace-pre-wrap">{feedbackBody({ ...r, content: stripMetadata(r.content ?? '') })}</div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          );
        })()}
        {notice && !shareOpen && <p className="mt-2 text-xs text-gray-700">{notice}</p>}
        {canFeedback && (
          <div className="mt-3 space-y-2">
            <AutoResizeTextarea
              minRows={2}
              maxRows={6}
              className="w-full rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-black/10"
              placeholder="見直した方がよい点・次に活かしたい気づきを書いてください。"
              value={reviewText}
              onChange={(e) => setReviewText(e.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={onSaveFeedback}
                disabled={saving || !userId}
                className="rounded-xl bg-accent-action px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:bg-zinc-300"
                type="button"
              >
                {saving ? '保存中…' : editingLogId && editingKind === 'feedback' ? 'フィードバックを更新' : 'フィードバックを保存'}
              </button>
              {editingLogId && editingKind === 'feedback' && (
                <button
                  type="button"
                  onClick={cancelFeedbackEdit}
                  disabled={saving}
                  className="rounded-xl border border-black/10 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
                >
                  編集をやめる
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 社内に協力を求める：本人が共有操作をしたときだけ保存する。自分の投稿はこの欄で編集する */}
      {shareOpen && (
        <section ref={shareSectionRef} className="rounded-2xl border border-zinc-200 bg-white p-4">
          <div className="text-sm font-medium text-zinc-900">{shareEditing ? '社内に共有した投稿を編集' : '社内に共有する投稿'}</div>
          {!shareEditing && (
            <p className="mt-1 text-xs text-zinc-500">右側のAI経営コンサルタントの回答で「STAGE5に反映」を押すと、入力案をここに入れられます。保存されるのは「社内に共有する」を押したときだけです。</p>
          )}
          <AutoResizeTextarea
            minRows={3}
            maxRows={8}
            className="mt-2 w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-sm leading-6 outline-none focus:ring-2 focus:ring-black/10"
            placeholder="協力してほしいことを書いてください"
            value={shareDraft}
            onChange={(e) => setShareDraft(e.target.value)}
          />
          <p className="mt-2 text-[13px] text-zinc-600">この投稿は全社に共有されます。トップ画面の「最近動きのあったプロジェクト」に表示されます。</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onShareDraft(shareDraft.trim())}
              disabled={saving || !userId || !shareDraft.trim()}
              className="rounded-xl bg-accent-action px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:bg-zinc-300"
            >
              {saving ? (shareEditing ? '更新中…' : '共有中…') : shareEditing ? '更新する' : '社内に共有する'}
            </button>
            {shareEditing && (
              <button
                type="button"
                onClick={cancelShareEdit}
                disabled={saving}
                className="rounded-xl border border-black/10 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
              >
                編集をやめる
              </button>
            )}
            {notice && <span className="text-xs text-gray-700">{notice}</span>}
          </div>
        </section>
      )}

      </ProjectPlanSection>

      {/* 補助情報：必要な時だけ開く */}
      <section className="space-y-2">
        <div className="text-xs font-semibold tracking-wide text-gray-500">補助情報（必要な時だけ開く）</div>

        {props.onRecordKrActual && props.onRecordFinanceActual ? (
          <details className="rounded-2xl border border-black/10 bg-white p-3">
            <summary className="cursor-pointer text-sm font-medium text-gray-800">実績の登録（財務・KPI・KR）</summary>
            <div className="mt-3">
              <ActualRegistrationSection
                items={props.financeActualItems ?? []}
                maxYm={props.financeActualMaxYm}
                krs={props.krs}
                key={projectId}
                onRecordFinanceBatch={props.onRecordFinanceActual}
                comparison={props.financeComparison}
                fiscalYearEnd={props.fiscalYearEnd}
                projectStartYm={startedPlan?.startedAt.slice(0, 7)}
                financeReadOnly={props.financeReadOnly}
                onRecordKr={props.onRecordKrActual}
                onDraftChange={setRegistrationConsult}
              />
            </div>
          </details>
        ) : null}

        <details className="rounded-2xl border border-black/10 bg-white p-3">
          <summary className="cursor-pointer text-sm font-medium text-gray-800">社内の共有記録（全文）</summary>
          {sharedLogs.length === 0 ? (
            <p className="mt-3 text-sm text-gray-600">まだ共有された記録はありません。</p>
          ) : (
            <ul className="mt-3 divide-y divide-black/5">
              {sharedLogs.map((row, i) => {
                const cleanContent = stripMetadata(row.content ?? '');
                const fb = recordKindOf(cleanContent) === 'feedback';
                const { memo, help } = splitContent(cleanContent);
                return (
                  <li key={row.id ?? i} className="py-3">
                    {renderRecordHeader(row)}
                    {fb ? (
                      <div className="whitespace-pre-wrap text-sm text-gray-900">{feedbackBody({ ...row, content: cleanContent })}</div>
                    ) : (
                      <>
                        {memo && <div className="whitespace-pre-wrap text-sm text-gray-900">{memo}</div>}
                        {help && <div className="mt-2 whitespace-pre-wrap rounded-xl bg-gray-50 p-2 text-sm text-gray-800">支援依頼：{help}</div>}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </details>

        <details className="rounded-2xl border border-black/10 bg-white p-3">
          <summary className="cursor-pointer text-sm font-medium text-gray-800">自分の履歴（編集・削除）</summary>
          {loadingLogs ? (
            <p className="mt-3 text-sm text-gray-600">読み込み中…</p>
          ) : logs.length === 0 ? (
            <p className="mt-3 text-sm text-gray-600">まだ履歴がありません。</p>
          ) : (
            <ul className="mt-3 divide-y divide-black/5">
              {logs.map((row, i) => {
                const cleanContent = stripMetadata(row.content ?? '');
                const fb = recordKindOf(cleanContent) === 'feedback';
                const body = fb ? feedbackBody({ ...row, content: cleanContent }) : cleanContent;
                return (
                  <li key={row.id ?? i} className="py-3">
                    {renderRecordHeader(row)}
                    <div className="whitespace-pre-wrap text-sm text-gray-900">{body}</div>
                  </li>
                );
              })}
            </ul>
          )}
        </details>

        {stage4Proj && typeof (stage4Proj as any).workProgressPct === 'number' && (
          <details className="rounded-2xl border border-black/10 bg-white p-3">
            <summary className="cursor-pointer text-sm font-medium text-gray-800">過去の作業進捗率（参考）</summary>
            <p className="mt-3 text-sm text-gray-700">
              {(stage4Proj as any).workProgressPct}%。参考として保存されたもので、入力は終了しています。財務効果や実績には換算しません。
            </p>
          </details>
        )}
      </section>
        </section>
      </div>
    </div>
  );
}

/* =========================
 * ピラミッド（線でつなぐ）表示
 * ======================= */
type Box = { x: number; y: number; w: number; h: number };
const centerY = (b: Box) => b.y + b.h / 2;
const rightX = (b: Box) => b.x + b.w;
const leftX = (b: Box) => b.x;

function makeElbowPath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const midX = (from.x + to.x) / 2;
  return `M ${from.x} ${from.y} L ${midX} ${from.y} L ${midX} ${to.y} L ${to.x} ${to.y}`;
}

function clampText(s: string, max = 34) {
  const t = (s ?? '').trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1) + '…';
}

/* =========================
 * ページ本体
 * ======================= */
function ExecutionPageContent() {
  const { departments, editableCascadeResult } = useStrategyStore() as any;
  const { companyId: scopeCompanyId, strategyId: scopeStrategyId, hydrated, setCompanyScope } = useStrategyStore() as any;

  const access = useAccess();
  const accessCompanyId: string | undefined =
    (access as any)?.companyId ?? (useStrategyStore.getState().companyId as string | undefined);

  useEffect(() => {
    if (!accessCompanyId) return;

    // ★ 修正案1：同じ company の場合は setCompanyScope を呼ばない（restoreReady リセット防止）
    if (scopeCompanyId === accessCompanyId) {
      return;
    }

    if (scopeCompanyId && scopeCompanyId !== accessCompanyId) {
      hardResetForCompanySwitch(accessCompanyId);
    } else {
      setCompanyScope(accessCompanyId);
    }
  }, [accessCompanyId, scopeCompanyId, setCompanyScope]);

  useEffect(() => {
    if (!accessCompanyId) return;
    let cancelled = false;
    const run = async () => {
      if (hydrated && scopeCompanyId === accessCompanyId) {
        return;
      }

      try {
        if (DEBUG) console.log('[execution] 📥 loadAndHydrate 開始', { accessCompanyId });
        await loadAndHydrate(accessCompanyId);
        if (DEBUG) console.log('[execution] ✅ loadAndHydrate 完了');
      } catch (err) {
        const errObj = err as any;
        console.error('[execution] ❌ loadAndHydrate error:', {
          message: errObj?.message || String(err),
          code: errObj?.code,
        });
      } finally {
        if (!cancelled) {
          if (DEBUG) console.log('[execution] 🏁 loadAndHydrate effect 終了');
        }
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [accessCompanyId, hydrated, scopeCompanyId]);

  useAutoSave({
    enabled: true,
    requireHydrated: true,
    requireSession: true,
    debounceMs: 1200,
    minIntervalMs: 1500,
    mode: 'payload',
  });
  const user = useUserStore((s) => s.user);

  const searchParams = useSearchParams();

  const cascade: Department[] = useMemo(() => {
    const base: Department[] = Array.isArray(departments) ? (departments as Department[]) : [];
    const alt: Department[] = Array.isArray(editableCascadeResult) ? (editableCascadeResult as Department[]) : [];

    if (base.length === 0) return alt;

    const merged = base.map((d, i) => {
      const a = alt[i];
      return { ...d, name: d.name ?? a?.name, mission: d.mission ?? a?.mission, strategy: d.strategy ?? a?.strategy };
    });

    // ★ restore-source ログ追加（PHASE 1 cleanup 検証用）
    const projsByDept = new Map<string, number>();
    for (const dept of merged) {
      const projCount = (dept?.projects ?? []).length;
      if (projCount > 0) {
        projsByDept.set(dept.name, projCount);
      }
    }

    if (merged.length > 0) {
      console.log('[diag][stage5:restore-source]', {
        source: 'strategy_data.departments',
        totalDepartments: merged.length,
        projectCounts: Object.fromEntries(projsByDept),
        timestamp: new Date().toISOString(),
      });
    }

    return merged;
  }, [editableCascadeResult, departments]);

  const isHydrating = !hydrated || scopeCompanyId !== accessCompanyId;

  // --- ストーリー（draft/edited/final）を安全に取り出す ---
  const storeAny = useStrategyStore() as any;
  const storyViewMode: 'draft' | 'edited' | 'final' = (storeAny?.storyViewMode as any) ?? 'draft';

  const storyBlocks = useMemo(() => {
    const draft = storeAny?.finalStoryDraft ?? storeAny?.finalStoryDraftRaw ?? storeAny?.finalStoryDraftBlocks;
    const edited = storeAny?.finalStoryEdited ?? storeAny?.finalStoryEditedRaw ?? storeAny?.finalStoryEditedBlocks;
    const fin = storeAny?.finalStoryFinal ?? storeAny?.finalStoryFinalRaw ?? storeAny?.finalStoryFinalBlocks;

    if (storyViewMode === 'edited') return edited ?? draft ?? fin ?? null;
    if (storyViewMode === 'final') return fin ?? draft ?? edited ?? null;
    return draft ?? edited ?? fin ?? null;
  }, [storeAny, storyViewMode]);

  const storyText = useMemo(() => normalizeStoryToText(storyBlocks), [storyBlocks]);

  // ===== 修正: DB実OKR Map を作成（fetch 直後に構築） =====
  const [dbOkrsData, setDbOkrsData] = useState<any[]>([]);
  const [dbOkrMap, setDbOkrMap] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;

    const loadDbOkrs = async () => {
      if (!scopeCompanyId || !scopeStrategyId) {
        setDbOkrsData([]);
        setDbOkrMap({});
        return;
      }

      try {
        // ===== fetch 実行 =====
        const { data, error } = await supabase
          .from('okrs')
          .select('id, objective, company_id, strategy_id, department_id, project_id')
          .eq('company_id', scopeCompanyId)
          .eq('strategy_id', scopeStrategyId);

        if (!alive) return;

        if (error) {
          console.warn('[STAGE5-load-db-okrs-error]', error);
          setDbOkrsData([]);
          setDbOkrMap({});
        } else if (Array.isArray(data)) {
          const fetchedCount = data.length;

          // ===== fetch 直後に log =====
          console.log('[STAGE5-load-db-okrs-success]', {
            count: fetchedCount,
            companyId: scopeCompanyId,
            strategyId: scopeStrategyId,
          });

          // ===== fetch 直後に map を構築（タイミングズレ防止） =====
          const map: Record<string, string> = {};
          data.forEach((okr: any) => {
            if (okr?.id && okr?.objective) {
              const normalizedObjective = normalizeObjectiveKey(okr.objective);

              // ★ Approach A: okr.project_id must exist (saved by okr.page with proj.id)
              // Do not use 'no-project' fallback - skip corrupted entries instead
              if (!okr.project_id) {
                console.warn('[STAGE5-dbOkrMap] okr.project_id missing (data corruption)', {
                  okrId: okr.id,
                  objective: okr.objective,
                  strategyId: okr.strategy_id,
                });
                return;  // skip this okr from map
              }

              // Log migration detection for diagnostics
              if (!okr.project_id.startsWith('proj-')) {
                console.info('[STAGE5-dbOkrMap] okr using legacy project_id format', {
                  okrId: okr.id,
                  projectId: okr.project_id,
                  format: 'title-based (legacy)',
                });
              }

              const key = `${scopeCompanyId}::${scopeStrategyId}::${okr.project_id}::${normalizedObjective}`;
              map[key] = okr.id;
            }
          });

          const entryCount = Object.keys(map).length;

          // ===== map 構築後に log（修正: sourceArrayLength と entryCount 整合確認） =====
          console.log('[STAGE5-db-okr-map-built]', {
            fetchedCount,
            sourceArrayIsArray: Array.isArray(data),
            sourceArrayLength: data.length,
            entryCount,
            source: 'db_okrs_table',
            companyId: scopeCompanyId,
            strategyId: scopeStrategyId,
            // ===== 修正: allObjectives を一時的に追加（件数8なので許容） =====
            allObjectives: data.map(okr => ({
              id: okr.id,
              objective: okr.objective,
              project_id: okr.project_id,
              strategy_id: okr.strategy_id,
            })),
            ...(entryCount > 0 && {
              firstThreeObjectives: data.slice(0, 3).map(o => o.objective),
              firstThreeIds: data.slice(0, 3).map(o => o.id),
              sampleMapEntries: Object.entries(map).slice(0, 3).map(([k, v]) => ({
                mapKey: k,
                dbOkrId: v,
              })),
            }),
            ...(entryCount === 0 && {
              reason: 'no valid entries with id+objective',
              sampleData: data.slice(0, 1).map(okr => ({
                id: okr.id,
                objective: okr.objective,
                projectId: okr.project_id,
              })),
            }),
          });

          // ===== state 更新（整合確認済みの data + map を同時更新） =====
          // ===== 修正: map が実際に変わった場合だけ setState を呼ぶ（無限ループ防止） =====
          setDbOkrsData((prevData) => {
            const prevStr = JSON.stringify(prevData?.map((x: any) => ({ id: x.id, objective: x.objective })) ?? []);
            const nextStr = JSON.stringify(data.map((x: any) => ({ id: x.id, objective: x.objective })));
            if (prevStr === nextStr) return prevData;
            return data;
          });

          setDbOkrMap((prevMap) => {
            const prevStr = JSON.stringify(Object.entries(prevMap ?? {}).sort());
            const nextStr = JSON.stringify(Object.entries(map).sort());
            if (prevStr === nextStr) return prevMap;
            return map;
          });
        }
      } catch (err) {
        console.error('[STAGE5-load-db-okrs-exception]', err);
        if (alive) {
          setDbOkrsData([]);
          setDbOkrMap({});
        }
      }
    };

    loadDbOkrs();
    return () => {
      alive = false;
    };
  }, [scopeCompanyId, scopeStrategyId]);

  // ===== ピラミッド表示用のデータ（部門 -> プロジェクト）=====
  const pyramid = useMemo(() => {
    return cascade.map((dept, di) => {
      const tone = deptTone(di);
      const projects = (dept?.projects ?? []).map((proj: any, pi: number) => {
        const strictProj = toStrictProject(proj);

        // ★ Approach A: Prioritize DB-backed OKRs (source='db') over snapshot OKRs
        // DB OKRs have UUID-like id (from DB), snapshot OKRs may have old/stale ids
        // Filter to include only DB-backed ones (heuristic: id length > 20 chars = likely UUID)
        const allOkrs = Array.isArray(proj?.okrs) ? proj.okrs : [];
        const dbBackedOkrs = allOkrs.filter((o: any) => {
          // UUID-like id: 36 chars (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
          // or sufficiently long hex/UUID format
          return o?.id && String(o.id).length >= 36;
        });
        const okrs = dbBackedOkrs.length > 0 ? dbBackedOkrs : allOkrs;

        // ★ DEBUG: Verify DB OKR selection in useMemo(pyramid)
        if (di === 0 && pi === 0 && allOkrs.length > 0) {
          const selectedOkr = okrs[0];
          console.log('[pyramid-okr-selection]', {
            projTitle: strictProj.title,
            projId: proj?.id,
            totalAllOkrs: allOkrs.length,
            totalDbBackedOkrs: dbBackedOkrs.length,
            selectedOkrId: selectedOkr?.id,
            selectedOkrIdLength: String(selectedOkr?.id).length,
            selectedOkrSource: selectedOkr?.source,
            allOkrIds: allOkrs.map((o: any) => ({ id: o?.id, idLength: String(o?.id).length, source: o?.source })),
          });
        }

        const okrsV2 = Array.isArray((proj as any)?.okrsV2) ? ((proj as any).okrsV2 as any[]) : [];
        const v2Labels = okrsV2.map((k) => String(k?.label ?? '')).filter(Boolean);

        // 実行支援で開く対象（基本は o=0）
        const oIndex = okrs.length > 0 ? 0 : 0;
        const okr = okrs[oIndex];
        const strictO = okr ? toStrictOKR(okr) : null;

        let objective = '';
        let keyResults: string[] = [];

        if (strictO) {
          objective = strictO.objective || (v2Labels.length ? '構造化KRに基づく実行（自動生成）' : '');
          keyResults = [...strictO.keyResults];
        } else if (v2Labels.length) {
          objective = '構造化KRに基づく実行（自動生成）';
          keyResults = [];
        } else {
          objective = '';
          keyResults = [];
        }

        if (v2Labels.length) keyResults = [...keyResults, ...v2Labels];

        // ===== TASK 1: List item shape logging =====
        const resolvedDeptId = dept?.id ?? undefined;
        const resolvedProjId = proj?.id ?? undefined;
        if (di === 0 && pi === 0) {
          console.log('[STAGE5-list-item-shape]', {
            deptName: dept?.name,
            deptId: resolvedDeptId,
            deptIdType: typeof resolvedDeptId,
            deptIdNull: resolvedDeptId === null,
            deptIdUndefined: resolvedDeptId === undefined,
            projectTitle: strictProj.title,
            projectId: resolvedProjId,
            projectIdType: typeof resolvedProjId,
            okrId: okrKey(di, pi, oIndex, okr ?? { id: undefined }),
            progressOkrId: resolveProgressOkrId(okr),
            companyId: scopeCompanyId,
            strategyId: scopeStrategyId,
            deptRaw: dept,
            deptKeys: dept ? Object.keys(dept) : [],
            timestamp: new Date().toISOString(),
          });
        }

        // ===== TASK 2: departmentId fallback - use cascade index if dept.id is undefined =====
        // dept.id が無い場合は、cascade のインデックス di を部門 ID として機能させる
        // または、departments 配列内の位置情報をIDとして使用
        // TASK 2+3: 型を明示的に string に統一（number は許さない）
        const finalDeptId: string = resolvedDeptId ? String(resolvedDeptId) : `dept_${di}`;

        return {
          di,
          pi,
          oi: oIndex,
          tone,
          deptName: dept?.name ?? '',
          mission: dept?.mission ?? '',
          title: strictProj.title,
          okrCount: okrs.length > 0 ? okrs.length : v2Labels.length > 0 ? 1 : 0,
          selection: (() => {
            // ===== TASK 2/3: Normalized key lookup =====
            let dbOkrId: string | undefined = undefined;
            let mapHit = false;

            if (objective && scopeCompanyId && scopeStrategyId) {
              const normalizedObjective = normalizeObjectiveKey(objective);

              // ★ Approach A: resolvedProjId should exist (generated in cascade/toProjectFromDraft)
              // Do not use 'no-project' fallback - explicit fail with logging
              let lookupKey = '';
              let projectIdForKey = resolvedProjId || 'undefined (missing proj.id)';

              if (!resolvedProjId) {
                console.warn('[STAGE5-lookup] proj.id missing (expected from Approach A)', {
                  di,
                  pi,
                  deptName: dept?.name,
                  projectTitle: strictProj.title,
                  objective,
                });
                dbOkrId = undefined;
                mapHit = false;
              } else {
                lookupKey = `${scopeCompanyId}::${scopeStrategyId}::${resolvedProjId}::${normalizedObjective}`;
                dbOkrId = dbOkrMap[lookupKey];
                mapHit = !!dbOkrId;
              }

              // ★ Approach A: mapHit=false の場合、必要に応じて DEBUG ログ出力
              if (!mapHit && process.env.NODE_ENV === 'development') {
                // Fallback detection: proj.id missing or snapshot OKR selected
                const keysWithProjectId = resolvedProjId ? Object.keys(dbOkrMap).filter((k) => k.includes(`::${resolvedProjId}::`)) : [];
                if (!resolvedProjId || keysWithProjectId.length === 0) {
                  if (objective.includes('自動車OEM')) {
                    console.debug('[STAGE5] mapHit=false (proj.id missing or no DB match)', {
                      objective,
                      projectId: resolvedProjId || 'undefined',
                      matchCount: keysWithProjectId.length,
                    });
                  }
                }
              }

              // ===== 修正 3 + TASK 1/4: Detailed lookup log with candidates (first OKR only) =====
              if (di === 0 && pi === 0) {
                let sameObjectiveCandidates: any[] = [];
                let sameProjectCandidates: any[] = [];

                // mapHit = false の場合、詳細な候補分析
                if (!mapHit && Array.isArray(dbOkrsData)) {
                  const normalizedObjFromDb = normalizeObjectiveKey(objective);

                  // 候補1: 同じ objective を持つ DB OKR
                  sameObjectiveCandidates = (dbOkrsData as any[])
                    .filter((okr) => normalizeObjectiveKey(okr.objective) === normalizedObjFromDb)
                    .slice(0, 5)
                    .map((okr) => ({
                      id: okr.id,
                      objective: okr.objective,
                      normalizedObjective: normalizeObjectiveKey(okr.objective),
                      project_id: okr.project_id,
                      strategy_id: okr.strategy_id,
                      company_id: okr.company_id,
                    }));

                  // 候補2: 同じ project_id を持つ DB OKR
                  if (resolvedProjId) {
                    sameProjectCandidates = (dbOkrsData as any[])
                      .filter((okr) => okr.project_id === resolvedProjId)
                      .slice(0, 5)
                      .map((okr) => ({
                        id: okr.id,
                        objective: okr.objective,
                        normalizedObjective: normalizeObjectiveKey(okr.objective),
                        project_id: okr.project_id,
                        strategy_id: okr.strategy_id,
                        company_id: okr.company_id,
                      }));
                  }
                }

                console.log('[STAGE5-db-okr-map-lookup]', {
                  objective,
                  normalizedObjective,
                  projectTitle: strictProj.title,
                  projectId: projectIdForKey,
                  lookupKey,
                  mapHit,
                  dbOkrId: dbOkrId || 'not found',
                  // ===== 修正: mapHit=false のときに候補を分類 =====
                  ...(sameObjectiveCandidates.length > 0 && {
                    sameObjectiveCandidates,
                  }),
                  ...(sameProjectCandidates.length > 0 && {
                    sameProjectCandidates,
                  }),
                  ...(sameObjectiveCandidates.length === 0 && sameProjectCandidates.length === 0 && !mapHit && {
                    noCandidatesFound: true,
                    note: 'DB に該当する objective も project_id も見つかりません',
                  }),
                });
              }
            }

            return {
              deptName: dept?.name ?? '',
              projectTitle: strictProj.title,
              objective,
              keyResults,
              // ===== TASK 4: dbOkrId + mapHit flag =====
              dbOkrId,
              mapHit,
              displayOkrId: okrKey(di, pi, oIndex, okr ?? { id: undefined }),
              okrId: okrKey(di, pi, oIndex, okr ?? { id: undefined }),
              progressOkrId: resolveProgressOkrId(okr),
              // ===== TASK 3: departmentId, projectId, companyId, strategyId を追加 =====
              // ===== TASK 2: fallback で dept_${di} を使用 =====
              departmentId: finalDeptId,
              projectId: resolvedProjId,
              companyId: scopeCompanyId ?? undefined,
              strategyId: scopeStrategyId ?? undefined,
            };
          })(),
          projForCard: { ...(proj as any), title: strictProj.title },
        };
      }).filter((p) => isListedOnExecution(p.projForCard));

      return {
        di,
        tone,
        deptName: dept?.name ?? '',
        mission: dept?.mission ?? '',
        projects,
      };
    });
  }, [cascade, scopeStrategyId, scopeCompanyId, dbOkrMap, dbOkrsData]);

  // ===== okrId → impact スコアの map =====
  const okrTargetScores = useStrategyStore((s: any) => s.okrTargetScores ?? {});
  const projectImpactMap = useMemo(() => {
    const map: Record<string, { max: number; count: number }> = {};
    pyramid.forEach((dept) => {
      dept.projects.forEach((proj) => {
        const key = `${proj.di}:${proj.pi}`;
        let max = 0;
        let count = 0;
        (proj.selection.keyResults || []).forEach(() => {
          // 各プロジェクトの OKR から score を取得
        });
        if (proj.selection.okrId) {
          const score = okrTargetScores[proj.selection.okrId] ?? 0;
          max = Math.max(max, score);
          count++;
          console.log('[STAGE5-impact-map] okrId:', proj.selection.okrId, 'score:', score, 'max:', max);
        }
        map[key] = { max, count };
      });
    });
    console.log('[STAGE5-page-init] projectImpactMap:', map);
    return map;
  }, [pyramid, okrTargetScores]);


  const activityStorageKey = useMemo(
    () => `stage5-project-seen:${scopeStrategyId || scopeCompanyId || 'default'}`,
    [scopeStrategyId, scopeCompanyId]
  );
  const [projectActivityMap, setProjectActivityMap] = useState<Record<string, { latestAt?: string; count: number }>>({});
  const [seenActivityMap, setSeenActivityMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(activityStorageKey);
      setSeenActivityMap(raw ? JSON.parse(raw) : {});
    } catch {
      setSeenActivityMap({});
    }
  }, [activityStorageKey]);

  const persistSeenActivity = useCallback((
    updater: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)
  ) => {
    setSeenActivityMap((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      const prevStr = JSON.stringify(prev);
      const nextStr = JSON.stringify(next);
      if (prevStr === nextStr) return prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(activityStorageKey, nextStr);
        } catch {}
      }
      return next;
    });
  }, [activityStorageKey]);

  const markProjectActivitySeen = useCallback((okrId?: string, at?: string) => {
    if (!okrId || !at) return;
    persistSeenActivity((prev) => {
      const prevAt = prev[okrId];
      if (prevAt && prevAt >= at) return prev;
      return { ...prev, [okrId]: at };
    });
  }, [persistSeenActivity]);

  // ===== ref to track previous okrIds and prevent infinite loads =====
  const prevOkrIdsRef = useRef<string[]>([]);

  useEffect(() => {
    const okrIds = Array.from(
      new Set(
        pyramid
          .map((dept) => dept.projects.map((proj) => proj.selection.progressOkrId).filter(Boolean))
          .flat()
      )
    ) as string[];

    // ===== compare with previous okrIds =====
    const okrIdsStr = JSON.stringify(okrIds.sort());
    const prevOkrIdsStr = JSON.stringify(prevOkrIdsRef.current.sort());

    if (okrIdsStr === prevOkrIdsStr) return;
    prevOkrIdsRef.current = okrIds;

    if (!okrIds.length) {
      setProjectActivityMap((prevMap) => {
        if (Object.keys(prevMap).length === 0) return prevMap;
        return {};
      });
      return;
    }

    let alive = true;
    const loadProjectActivity = async () => {
      const { data, error } = await supabase
        .from('progress_logs')
        .select('okr_id, created_at')
        .in('okr_id', okrIds)
        .order('created_at', { ascending: false })
        .limit(Math.max(okrIds.length * 8, 50));

      if (!alive) return;
      if (error) {
        console.warn('[STAGE5-project-activity] load error', error);
        return;
      }

      const next: Record<string, { latestAt?: string; count: number }> = {};
      (data ?? []).forEach((row: any) => {
        const okrId = String(row?.okr_id ?? '').trim();
        const createdAt = typeof row?.created_at === 'string' ? row.created_at : undefined;
        if (!okrId) return;
        const prev = next[okrId];
        if (!prev) {
          next[okrId] = { latestAt: createdAt, count: 1 };
          return;
        }
        next[okrId] = {
          latestAt: prev.latestAt && createdAt ? (prev.latestAt > createdAt ? prev.latestAt : createdAt) : prev.latestAt ?? createdAt,
          count: prev.count + 1,
        };
      });

      // ===== also check if next is the same as current before setState =====
      setProjectActivityMap((prevMap) => {
        const prevStr = JSON.stringify(Object.entries(prevMap).sort());
        const nextStr = JSON.stringify(Object.entries(next).sort());
        if (prevStr === nextStr) return prevMap;
        return next;
      });
    };

    loadProjectActivity();
    return () => {
      alive = false;
    };
  }, [pyramid]);

  const projectUpdateMap = useMemo(() => {
    const map: Record<string, { hasUnread: boolean; latestAt?: string; count: number }> = {};
    pyramid.forEach((dept) => {
      dept.projects.forEach((proj) => {
        const key = `${proj.di}:${proj.pi}`;
        const progressOkrId = proj.selection.progressOkrId;
        const activity = progressOkrId ? projectActivityMap[progressOkrId] : undefined;
        const seenAt = progressOkrId ? seenActivityMap[progressOkrId] : undefined;
        const latestAt = activity?.latestAt;
        map[key] = {
          hasUnread: Boolean(latestAt && (!seenAt || latestAt > seenAt)),
          latestAt,
          count: activity?.count ?? 0,
        };
      });
    });
    return map;
  }, [pyramid, projectActivityMap, seenActivityMap]);

  // ===== 選択（実行支援：OKR）=====
  const [selected, setSelected] = useState<SelectedExecutionItem | null>(null);
  const meetingDirty = useRef(false);
  const onMeetingDirtyChange = useCallback((dirty: boolean) => { meetingDirty.current = dirty; }, []);
  const allowLeavingMeeting = () => !meetingDirty.current || window.confirm('未保存の会議メモがあります。閉じますか？');
  const setSelectedProject = useSelectedProjectStore((st) => st.setSelection);
  useEffect(() => {
    if (!selected || !selected.projectId || !selected.departmentId || !selected.companyId || !selected.strategyId) {
      setSelectedProject(null);
      return;
    }
    setSelectedProject({
      companyId: selected.companyId,
      strategyId: selected.strategyId,
      departmentId: selected.departmentId,
      projectId: selected.projectId,
      projectTitle: selected.projectTitle ?? '',
      departmentName: selected.deptName ?? '',
    });
  }, [selected, setSelectedProject]);
  useEffect(() => () => setSelectedProject(null), [setSelectedProject]);
  // 会社を切り替えたら、前の会社で選んだ施策を残さない
  const scopeCompanyKey = useStrategyStore((st: any) => st.companyId ?? null);
  const prevScopeCompanyKeyRef = useRef(scopeCompanyKey);
  useEffect(() => {
    if (prevScopeCompanyKeyRef.current === scopeCompanyKey) return;
    prevScopeCompanyKeyRef.current = scopeCompanyKey;
    setSelected(null);
  }, [scopeCompanyKey]);

  const selectedDi = selected?.di;
  const selectedPi = selected?.pi;
  const selectedKrs = useStrategyStore((st: any) =>
    typeof selectedDi === 'number' && typeof selectedPi === 'number'
      ? (st.departments?.[selectedDi]?.projects?.[selectedPi]?.okrsV2 ?? NO_KRS)
      : undefined,
  ) as KRStructured[] | undefined;

  const recordKrActualFor = useCallback(
    async (krId: string, actual: KrActual): Promise<KrRecordResult> => {
      if (typeof selectedDi !== 'number' || typeof selectedPi !== 'number') {
        return { ok: false, error: '施策が選択されていません。' };
      }
      const selectedProject = (useStrategyStore.getState() as any).departments?.[selectedDi]?.projects?.[selectedPi];
      const monthRefusal = actualMonthRefusal(selectedProject, actual.asOf.slice(0, 7));
      if (monthRefusal) return { ok: false, error: monthRefusal };
      const who = useUserStore.getState();
      return saveKrActualAt({
        departmentIndex: selectedDi,
        projectIndex: selectedPi,
        krId,
        actual,
        actor: { userId: who.user?.id ?? '', role: who.role ?? null },
      });
    },
    [selectedDi, selectedPi],
  );

  const selectedFinanceProject = useStrategyStore((st: any) =>
    typeof selectedDi === 'number' && typeof selectedPi === 'number' ? st.departments?.[selectedDi]?.projects?.[selectedPi] : undefined,
  );
  const selectedFinanceActualItems = useMemo(() => financeActualItemsOf(selectedFinanceProject), [selectedFinanceProject]);
  const selectedFinanceActualMaxYm = useMemo(() => actualMaxYmOf(selectedFinanceProject), [selectedFinanceProject]);

  const fiscalYearEnd = useStrategyStore((state) => state.fiscalYearEnd);
  const financeRole = useUserStore((state) => state.role);
  const selectedFinanceComparison = useMemo(() => {
    if (!selectedFinanceProject) return [];
    const department = { projects: [selectedFinanceProject] } as Department;
    return planActualProjectsOf([department], fiscalYearEnd || '12')[0]?.items ?? [];
  }, [selectedFinanceProject, fiscalYearEnd]);
  const selectedFinanceProjectId = String(selectedFinanceProject?.id ?? '').trim();

  const recordFinanceActualFor = useCallback(
    async (changes: FinanceActualChange[]): Promise<FinanceActualRecordResult> => {
      const store = useStrategyStore.getState();
      if (!selectedFinanceProjectId) return { ok: false, error: '施策が選択されていません。' };
      const result = await writeFinanceActualBatch({
        companyId: store.companyId ?? '',
        strategyId: store.strategyId ?? '',
        projectId: selectedFinanceProjectId,
        userId: useUserStore.getState().user?.id ?? '',
      }, changes);
      return result.ok ? { ok: true } : { ok: false, error: result.message };
    },
    [selectedFinanceProjectId],
  );

  const queryOkrId = (searchParams.get('okrId') ?? '').trim();
  const queryProjectId = (searchParams.get('projectId') ?? '').trim();
  const queryDepartmentId = (searchParams.get('departmentId') ?? '').trim();
  const hasAutoOpenQuery = Boolean(queryOkrId || queryProjectId || queryDepartmentId);
  const autoOpenedRef = useRef<string>('');

  // モーダル：ストーリー / 部門
  const [storyOpen, setStoryOpen] = useState(false);
  const [deptOpen, setDeptOpen] = useState<{ open: boolean; di: number | null }>({ open: false, di: null });



  const resolveSelectionToDbBacked = useCallback(
    async (sel: SelectedExecutionItem): Promise<SelectedExecutionItem> => {
      if (sel.resolvedDbOkrId?.trim()) return sel;

      const objective = String(sel.objective ?? '').trim();
      const strategyId = String(sel.strategyId ?? scopeStrategyId ?? '').trim();
      const companyId = String(sel.companyId ?? scopeCompanyId ?? accessCompanyId ?? '').trim();
      const projectId = String(sel.projectId ?? '').trim();

      const resolved = await resolveExistingDbOkrId(
        {
          dbOkrId: sel.dbOkrId,
          okrId: sel.okrId,
          progressOkrId: sel.progressOkrId,
          displayOkrId: sel.displayOkrId,
          objective,
          projectId,
          companyId,
          strategyId,
        },
        {
          dbOkrMap: dbOkrMap as Record<string, string | undefined>,
          cachedRows: Array.isArray(dbOkrsData) ? (dbOkrsData as any[]) : [],
        },
        okrReadDeps,
      );

      if (!resolved) {
        console.warn('[STAGE5-resolve-selection-unresolved]', {
          objective: sel.objective,
          projectId,
          departmentId: sel.departmentId,
          strategyId,
          reason: 'db-backed OKR not found',
        });
        return { ...sel, resolvedDbOkrId: undefined };
      }
      if (resolved.direct) return { ...sel, resolvedDbOkrId: resolved.id };
      return { ...sel, dbOkrId: resolved.id, resolvedDbOkrId: resolved.id, mapHit: true };
    },
    [accessCompanyId, dbOkrMap, dbOkrsData, scopeCompanyId, scopeStrategyId]
  );

  const openExecutionSelection = useCallback(
    async (baseSel: SelectedExecutionItem) => {
      const sel = await resolveSelectionToDbBacked(baseSel);
      const current = useSelectedProjectStore.getState().selection;
      if (current && (current.projectId !== sel.projectId || current.departmentId !== sel.departmentId) &&
        meetingDirty.current && !window.confirm('未保存の会議メモがあります。別の施策を開きますか？')) return sel;
      setSelected((prev) => {
        if (
          prev &&
          prev.okrId === sel.okrId &&
          prev.progressOkrId === sel.progressOkrId &&
          prev.resolvedDbOkrId === sel.resolvedDbOkrId
        ) {
          return prev;
        }
        return sel;
      });

      console.log('[STAGE5-selected-built]', {
        objective: sel.objective,
        projectTitle: sel.projectTitle,
        dbOkrId: sel.dbOkrId || '(undefined)',
        resolvedDbOkrId: sel.resolvedDbOkrId || '(undefined)',
        displayOkrId: sel.displayOkrId,
        mapHit: sel.mapHit,
        projectId: sel.projectId,
        departmentId: sel.departmentId,
        companyId: sel.companyId,
        strategyId: sel.strategyId,
      });

      if (!sel.resolvedDbOkrId) {
        console.warn('[STAGE5-selected-warning-no-resolvedDbOkrId]', {
          reason: 'resolvedDbOkrId is undefined - modal open resolution failed',
          objective: sel.objective,
          projectId: sel.projectId,
          mapHit: sel.mapHit,
        });
      }

      return sel;
    },
    [resolveSelectionToDbBacked]
  );



  useEffect(() => {
    if (isHydrating) return;
    if (!hasAutoOpenQuery) return;
    if (selected) return;

    const queryKey = `${queryOkrId}::${queryProjectId}::${queryDepartmentId}`;
    if (autoOpenedRef.current === queryKey) return;

    let matched: SelectedExecutionItem | null = null;

    for (const dept of pyramid) {
      for (const proj of dept.projects) {
        const sel = { ...proj.selection, di: proj.di, pi: proj.pi };

        const okrMatched =
          !!queryOkrId &&
          [sel.dbOkrId, sel.progressOkrId, sel.okrId, sel.displayOkrId]
            .filter(Boolean)
            .some((v) => String(v).trim() === queryOkrId);

        const projectMatched =
          !!queryProjectId &&
          !!sel.projectId &&
          String(sel.projectId).trim() === queryProjectId;

        const departmentMatched =
          !!queryDepartmentId &&
          !!sel.departmentId &&
          String(sel.departmentId).trim() === queryDepartmentId;

        const shouldOpen =
          okrMatched ||
          (!!queryProjectId && !!queryDepartmentId && projectMatched && departmentMatched);

        if (shouldOpen) {
          matched = sel;
          break;
        }
      }
      if (matched) break;
    }

    if (!matched) return;

    void openExecutionSelection(matched);
    autoOpenedRef.current = queryKey;

    if (typeof window !== 'undefined') {
      const nextUrl = `${window.location.pathname}${window.location.hash || ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [
    isHydrating,
    hasAutoOpenQuery,
    queryOkrId,
    queryProjectId,
    queryDepartmentId,
    pyramid,
    selected,
    openExecutionSelection,
  ]);
  const selectedLatestActivityAt = selected?.progressOkrId
    ? projectActivityMap[selected.progressOkrId]?.latestAt
    : undefined;

  useEffect(() => {
    if (!selected?.progressOkrId) return;
    if (!selectedLatestActivityAt) return;
    markProjectActivitySeen(selected.progressOkrId, selectedLatestActivityAt);
  }, [selected?.progressOkrId, selectedLatestActivityAt, markProjectActivitySeen]);

  const deptModalData = useMemo(() => {
    if (!deptOpen.open || deptOpen.di == null) return null;
    const row = pyramid.find((x) => x.di === deptOpen.di);
    if (!row) return null;
    return row;
  }, [deptOpen.di, deptOpen.open, pyramid]);

  // ===== 線描画（SVG）=====
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const storyRef = useRef<HTMLButtonElement | null>(null);
  const deptRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const projRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [boxes, setBoxes] = useState<{
    story?: Box;
    depts: Record<number, Box>;
    projs: Record<string, Box>;
    w: number;
    h: number;
  }>({ depts: {}, projs: {}, w: 0, h: 0 });

  const recomputeLines = useCallback(() => {
    const root = canvasRef.current;
    if (!root) return;

    const rootRect = root.getBoundingClientRect();
    const sx = root.scrollLeft;
    const sy = root.scrollTop;

    const toBox = (el: HTMLElement | null): Box | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.left - rootRect.left + sx,
        y: r.top - rootRect.top + sy,
        w: r.width,
        h: r.height,
      };
    };

    const storyBox = toBox(storyRef.current);
    const deptBoxes: Record<number, Box> = {};
    for (const k of Object.keys(deptRefs.current)) {
      const di = Number(k);
      const b = toBox(deptRefs.current[di]);
      if (b) deptBoxes[di] = b;
    }

    const projBoxes: Record<string, Box> = {};
    for (const k of Object.keys(projRefs.current)) {
      const b = toBox(projRefs.current[k]);
      if (b) projBoxes[k] = b;
    }

    // svg は absolute 配置のため root.scrollHeight に含まれる。canvas を内容高さに縮めると
    // 前回の svg 高さが残って固着するので、svg の高さは計測した箱の最下端から決める。
    const contentBottom = Math.max(
      0,
      storyBox ? storyBox.y + storyBox.h : 0,
      ...Object.values(deptBoxes).map((b) => b.y + b.h),
      ...Object.values(projBoxes).map((b) => b.y + b.h),
    );

    setBoxes({
      story: storyBox ?? undefined,
      depts: deptBoxes,
      projs: projBoxes,
      w: Math.max(root.scrollWidth, root.clientWidth),
      h: Math.max(root.clientHeight, Math.ceil(contentBottom)),
    });
  }, []);

  useEffect(() => {
    recomputeLines();
  }, [recomputeLines, pyramid.length]);

  useEffect(() => {
    const root = canvasRef.current;
    if (!root) return;

    const onScroll = () => recomputeLines();
    root.addEventListener('scroll', onScroll, { passive: true });

    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => recomputeLines()) : null;
    ro?.observe(root);

    const onWin = () => recomputeLines();
    window.addEventListener('resize', onWin);

    return () => {
      root.removeEventListener('scroll', onScroll as any);
      ro?.disconnect();
      window.removeEventListener('resize', onWin);
    };
  }, [recomputeLines]);

  // ===== モバイルは簡易（既存カードを流用）=====
  const mobileCards = useMemo(() => {
    const items: JSX.Element[] = [];
    cascade.forEach((dept, di) => {
      (dept?.projects ?? []).forEach((proj: any, pi: number) => {
        const strictProj = toStrictProject(proj);
        // ★ Approach A: DB-backed OKRs のみを使用（snapshot OKRs を除外）
        const allOkrs = Array.isArray(proj?.okrs) ? proj.okrs : [];
        const dbBackedOkrs = allOkrs.filter((o: any) => {
          return o?.id && String(o.id).length >= 36;
        });
        const okrs = dbBackedOkrs.length > 0 ? dbBackedOkrs : allOkrs;
        const okrsV2 = Array.isArray((proj as any)?.okrsV2) ? ((proj as any).okrsV2 as any[]) : [];
        const projForCard = { ...(proj as any), title: strictProj.title };

        if (okrs.length > 0) {
          okrs.forEach((okr: any, oi: number) => {
            items.push(
              <ProjectCard
                key={`${dept?.name ?? 'dept'}-${strictProj.title}-okr-${oi}`}
                deptName={dept?.name ?? ''}
                project={projForCard as any}
                onClick={() => {
                  if (isHydrating) return;
                  const strictO = toStrictOKR(okr);
                  // ===== TASK 1: Card click - selected created =====
                  // ===== TASK 2: fallback for deptId =====
                  const selectedDeptId = dept?.id ? String(dept.id) : `dept_${di}`;
                  const selectedProjId = typeof (proj as any)?.id === 'string' ? (proj as any).id : undefined;
                  const next: SelectedExecutionItem = {
                    deptName: dept?.name ?? '',
                    projectTitle: strictProj.title,
                    objective: strictO.objective,
                    keyResults: strictO.keyResults,
                    okrId: okrKey(di, pi, oi, okr),
                    progressOkrId: resolveProgressOkrId(okr),
                    strategyId: scopeStrategyId,
                    departmentId: selectedDeptId,
                    projectId: selectedProjId,
                    companyId: scopeCompanyId,
                    krIds: [],
                    di,
                    pi,
                  };
                  void openExecutionSelection(next);
                }}
              />,
            );
          });
          return;
        }

        if (okrsV2.length > 0) {
          items.push(
            <ProjectCard
              key={`${dept?.name ?? 'dept'}-${strictProj.title}-v2`}
              deptName={dept?.name ?? ''}
              project={projForCard as any}
              onClick={() => {
                if (isHydrating) return;
                // ===== TASK 1: Card click okrsV2 - selected created =====
                // ===== TASK 2: fallback for deptId =====
                const selectedDeptId = dept?.id ? String(dept.id) : `dept_${di}`;
                const selectedProjId = typeof (proj as any)?.id === 'string' ? (proj as any).id : undefined;
                console.log('[STAGE5-open-modal-selected-okrsv2]', {
                  deptName: dept?.name,
                  deptId: selectedDeptId,
                  deptIdType: typeof selectedDeptId,
                  projectTitle: strictProj.title,
                  projectId: selectedProjId,
                  projectIdType: typeof selectedProjId,
                  okrId: okrKey(di, pi, 0, { id: undefined }),
                  progressOkrId: undefined,
                  companyId: scopeCompanyId,
                  strategyId: scopeStrategyId,
                  okrsV2Count: okrsV2.length,
                  timestamp: new Date().toISOString(),
                });
                const next: SelectedExecutionItem = {
                  deptName: dept?.name ?? '',
                  projectTitle: strictProj.title,
                  objective: '構造化KRに基づく実行（自動生成）',
                  keyResults: okrsV2.map((k: any) => String(k?.label ?? '')).filter(Boolean),
                  okrId: okrKey(di, pi, 0, { id: undefined }),
                  progressOkrId: undefined,
                  strategyId: scopeStrategyId,
                  departmentId: selectedDeptId,
                  projectId: selectedProjId,
                  companyId: scopeCompanyId,
                  krIds: okrsV2.map((k: any) => k.id).filter(Boolean),
                  di,
                  pi,
                };
                void openExecutionSelection(next);
              }}
            />,
          );
          return;
        }

        items.push(
          <ProjectCard key={`${dept?.name ?? 'dept'}-${strictProj.title}-no-okr`} deptName={dept?.name ?? ''} project={projForCard as any} onClick={() => {}} />,
        );
      });
    });
    return items;
  }, [cascade, isHydrating, scopeStrategyId, scopeCompanyId, openExecutionSelection]);

  return (
    <main className="min-h-screen bg-gray-50 avoid-agent-dock">
      <div className="px-4 pt-3">
        <AiProcessingBar prefix="stage5." />
      </div>
      {/* Header */}
      <ExecutionHeader
        isHydrating={isHydrating}
        selected={selected}
        nextAction={
          isHydrating
            ? undefined
            : stage5NextActionLine({ hasProjects: cascade.some((d) => (d.projects ?? []).length > 0) })
        }
      />


      {/* モバイル */}
      <div className="md:hidden -mx-3 px-3 sm:-mx-4 sm:px-4 pt-6">
        <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-2 snap-x snap-mandatory">
          {mobileCards.length ? (
            mobileCards.map((el, i) => (
              <div key={`m-${i}`} className="min-w-[calc(100vw-1.5rem)] sm:min-w-[calc(100vw-2rem)] md:hidden shrink-0 snap-start">
                {el}
              </div>
            ))
          ) : (
            <EmptyExecutionMessage isHydrating={isHydrating} />
          )}
        </div>
      </div>

      {/* md以上：横ピラミッド（線接続） */}
      <div className="hidden md:block p-6">
        <div
          ref={canvasRef}
          className="relative max-h-[calc(100vh-92px)] overflow-auto rounded-3xl border border-black/10 bg-white shadow-sm"
        >
          {/* SVG lines (under content) */}
          <svg
            className="absolute left-0 top-0 z-0 pointer-events-none"
            width={boxes.w}
            height={boxes.h}
            viewBox={`0 0 ${boxes.w} ${boxes.h}`}
          >
            {/* story -> dept */}
            {boxes.story
              ? Object.entries(boxes.depts).map(([k, db]) => {
                  const di = Number(k);
                  const from = { x: rightX(boxes.story!), y: centerY(boxes.story!) };
                  const to = { x: leftX(db), y: centerY(db) };
                  return (
                    <path
                      key={`s-d-${di}`}
                      d={makeElbowPath(from, to)}
                      className="stroke-bluegray"
                      strokeWidth={2}
                      fill="none"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={0.9}
                    />
                  );
                })
              : null}

            {/* dept -> proj */}
            {Object.entries(boxes.projs).map(([key, pb]) => {
              // key = `${di}:${pi}`
              const [diStr] = key.split(':');
              const di = Number(diStr);
              const db = boxes.depts[di];
              if (!db) return null;
              const from = { x: rightX(db), y: centerY(db) };
              const to = { x: leftX(pb), y: centerY(pb) };
              return (
                <path
                  key={`d-p-${key}`}
                  d={makeElbowPath(from, to)}
                  className="stroke-bluegray"
                  strokeWidth={1.5}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.8}
                />
              );
            })}
          </svg>

          {/* Content */}
          <div className="relative z-10 min-w-0 max-w-6xl mx-auto px-4 md:px-6 lg:px-6 py-5">
            <div className="flex min-w-[880px] items-start gap-6">
              {/* Story node (top tier) */}
              <button
                ref={storyRef}
                type="button"
                onClick={() => setStoryOpen(true)}
                className="group w-[272px] rounded-2xl border border-accent/30 bg-accent-soft hover:border-accent/50 px-5 py-4 text-left shadow-sm hover:shadow-md transition"
              >
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-accent-ink group-hover:text-accent-hover tracking-wide transition">経営戦略ストーリー</div>
                  <div className="text-sm font-semibold text-zinc-900 group-hover:text-accent-ink transition">全体方針と勝ち筋を確認</div>
                  <div className="text-xs text-zinc-600 group-hover:text-accent-hover transition">クリックで全文を表示</div>
                </div>
              </button>

              {/* Dept + Projects */}
              <div className="flex-1 space-y-3 pb-1">
                {pyramid.length ? (
                  pyramid.map((dept) => {
                    const tone = dept.tone;
                    const dot = toneToDot(tone);

                    return (
                      <div key={dept.di} className="flex items-start gap-6">
                        {/* Dept node */}
                        <button
                          ref={(el) => {
                            deptRefs.current[dept.di] = el;
                          }}
                          type="button"
                          onClick={() => setDeptOpen({ open: true, di: dept.di })}
                          className={`group w-[288px] rounded-2xl border border-zinc-200 bg-white hover:border-accent/40 hover:bg-accent-soft px-5 py-4 text-left shadow-sm transition`}
                        >
                          <div className="flex items-center gap-2">
                            <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
                            <div className="text-[15px] font-semibold text-bluegray-deep group-hover:text-accent-ink transition">
                              {dept.deptName?.trim() ? dept.deptName : '（部門名未設定）'}
                            </div>
                          </div>
                          <div className="mt-2 text-[13px] text-zinc-600 group-hover:text-zinc-800 transition">
                            ▶ クリックでミッション/一覧
                          </div>
                        </button>

                        {/* Projects node list (project tier) */}
                        <div className="flex-1">
                          <div className="text-xs font-semibold text-zinc-600 tracking-wide mb-2">プロジェクト</div>
                          <div className="grid grid-cols-1 gap-2">
                            {dept.projects.length ? (
                              dept.projects.map((p) => {
                                const key = `${p.di}:${p.pi}`;
                                return (
                                  <button
                                    key={key}
                                    ref={(el) => {
                                      projRefs.current[key] = el;
                                    }}
                                    type="button"
                                    onClick={() => {
                                      if (isHydrating) return;
                                      // objective が空＝OKR無しの場合は部門モーダルへ誘導
                                      if (!p.selection.objective && (p.selection.keyResults?.length ?? 0) === 0) {
                                        setDeptOpen({ open: true, di: p.di });
                                        return;
                                      }
                                      // ===== TASK 1: Desktop project button - selected from pyramid =====
                                      debugLog('[STAGE5-open-modal-selected-desktop]', {
                                        deptName: p.selection.deptName,
                                        deptId: p.selection.departmentId,
                                        deptIdType: typeof p.selection.departmentId,
                                        projectTitle: p.selection.projectTitle,
                                        projectId: p.selection.projectId,
                                        projectIdType: typeof p.selection.projectId,
                                        okrId: p.selection.okrId,
                                        progressOkrId: p.selection.progressOkrId,
                                        companyId: p.selection.companyId,
                                        strategyId: p.selection.strategyId,
                                        di: p.di,
                                        pi: p.pi,
                                        timestamp: new Date().toISOString(),
                                      });
                                      const sel: SelectedExecutionItem = { ...p.selection, di: p.di, pi: p.pi };
                                      void openExecutionSelection(sel);
                                    }}
                                    className="group w-full max-w-[560px] rounded-2xl border border-zinc-200 bg-white hover:border-accent/40 hover:bg-accent-soft px-4 py-2.5 text-left shadow-sm hover:shadow-md transition"
                                  >
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2 min-w-0">
                                          <div className="truncate text-[14px] font-semibold text-zinc-900 group-hover:text-accent-ink transition">{p.title || '（プロジェクト名未設定）'}</div>
                                          {isProjectStopped(p.projForCard) && (
                                            <span className="inline-flex items-center rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-semibold text-danger whitespace-nowrap">
                                              中止{actualMaxYmOf(p.projForCard) ? `（${actualMaxYmOf(p.projForCard)}）` : ''}
                                            </span>
                                          )}
                                          {(() => {
                                            const updateInfo = projectUpdateMap[key];
                                            if (!updateInfo?.hasUnread) return null;
                                            return (
                                              <span className="inline-flex items-center rounded-full bg-caution-soft px-2 py-0.5 text-[11px] font-semibold text-caution whitespace-nowrap">
                                                更新あり
                                              </span>
                                            );
                                          })()}
                                        </div>
                                        <div className="mt-1 text-xs text-zinc-500 group-hover:text-accent-hover transition">▶ クリックで詳細表示</div>
                                      </div>
                                      <div className="flex items-center gap-2 text-zinc-500 group-hover:text-accent-hover transition shrink-0">
                                        {(() => {
                                          const impactData = projectImpactMap[key];
                                          const score = impactData?.max ?? 0;
                                          return score > 0 ? (
                                            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-accent-ink">
                                              インパクト {score}/5
                                            </span>
                                          ) : null;
                                        })()}
                                      </div>
                                    </div>
                                  </button>
                                );
                              })
                            ) : (
                              <div className="text-sm text-zinc-500">プロジェクトがありません。</div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <EmptyPyramidMessage isHydrating={isHydrating} />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 実行支援：モーダル */}
      <ExecPanel
        key={
          selected
            ? selected.resolvedDbOkrId ??
              selected.progressOkrId ??
              selected.okrId ??
              (selected.projectId ? `${selected.departmentId ?? ''}:${selected.projectId}:${selected.di ?? ''}:${selected.pi ?? ''}` : null) ??
              'no-selection'
            : 'no-selection'
        }
        open={!!selected}
        onClose={() => { if (allowLeavingMeeting()) setSelected(null); }}
        onMeetingDirtyChange={onMeetingDirtyChange}
        userId={user?.id}
        deptName={selected?.deptName ?? ''}
        projectTitle={selected?.projectTitle ?? ''}
        objective={selected?.objective ?? ''}
        keyResults={selected?.keyResults ?? []}
        // ===== TASK 3: dbOkrId と displayOkrId を pass =====
        dbOkrId={selected?.dbOkrId}
        resolvedDbOkrId={selected?.resolvedDbOkrId}
        displayOkrId={selected?.displayOkrId}
        // ===== TASK 4: mapHit を pass =====
        mapHit={selected?.mapHit}
        okrId={selected?.okrId ?? ''}
        progressOkrId={selected?.progressOkrId}
        strategyId={selected?.strategyId}
        departmentId={selected?.departmentId}
        projectId={selected?.projectId}
        companyId={selected?.companyId ?? ''}
        krIds={selected?.krIds ?? []}
        di={selected?.di}
        pi={selected?.pi}
        krs={selectedKrs}
        onRecordKrActual={recordKrActualFor}
        financeActualItems={selectedFinanceActualItems}
        financeActualMaxYm={selectedFinanceActualMaxYm}
        financeComparison={selectedFinanceComparison}
        fiscalYearEnd={fiscalYearEnd}
        financeReadOnly={financeRole !== 'admin' && financeRole !== 'manager'}
        onRecordFinanceActual={recordFinanceActualFor}
        onActivitySaved={({ okrId, at }) => {
          setProjectActivityMap((prev) => {
            const before = prev[okrId];
            return {
              ...prev,
              [okrId]: {
                latestAt: before?.latestAt && before.latestAt > at ? before.latestAt : at,
                count: (before?.count ?? 0) + 1,
              },
            };
          });
        }}
      />
      {/* ストーリー：モーダル（本文） */}
      <ModalShell
        open={storyOpen}
        onClose={() => setStoryOpen(false)}
        title="経営戦略ストーリー"
        subtitle="Stage2 最終ストーリー（Draft/Edited/Final）"
        icon={<BookOpen className="h-5 w-5 text-gray-800" />}
        width="clamp(720px, 70vw, 1100px)"
      >
        <div className="p-6 space-y-4">
          <div className="rounded-3xl border border-black/10 bg-white/70 p-5 shadow-sm">
            <div className="text-xs font-semibold text-gray-500 tracking-wide mb-2">本文</div>
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-gray-900">
              {storyText?.trim() ? storyText : '（ストーリー未生成 / 未設定）'}
            </div>
          </div>
          <div className="text-[11px] text-gray-500">
            ※ もしここが空なら、Stage2 側で最終ストーリー（draft/edited/final）の保存が行われているかを確認してください。
          </div>
        </div>
      </ModalShell>

      {/* 部門：モーダル（ミッション＋プロジェクト一覧） */}
      <ModalShell
        open={!!deptModalData}
        onClose={() => setDeptOpen({ open: false, di: null })}
        title="部門ミッション"
        subtitle={deptModalData?.deptName ?? ''}
        icon={<Building2 className="h-5 w-5 text-gray-800" />}
        width="clamp(640px, 58vw, 980px)"
      >
        <div className="p-6 space-y-5">
          <section className="rounded-3xl border border-black/10 bg-white/70 p-5 shadow-sm">
            <div className="text-xs font-semibold text-gray-500 tracking-wide mb-2">ミッション</div>
            <div className="text-sm text-gray-900 whitespace-pre-wrap leading-relaxed">
              {deptModalData?.mission?.trim() ? deptModalData.mission : '（ミッション未設定）'}
            </div>
          </section>

          <section className="rounded-3xl border border-black/10 bg-white/70 p-5 shadow-sm">
            <div className="text-xs font-semibold text-gray-500 tracking-wide mb-3">プロジェクト</div>
            <div className="grid grid-cols-1 gap-3">
              {deptModalData?.projects?.length ? (
                deptModalData.projects.map((p) => (
                  <button
                    key={`${p.di}:${p.pi}:modal`}
                    type="button"
                    onClick={() => {
                      if (isHydrating) return;
                      if (!p.selection.objective && (p.selection.keyResults?.length ?? 0) === 0) return;
                      // ===== TASK 1: Dept modal project button - selected from pyramid =====
                      console.log('[STAGE5-open-modal-selected-dept-modal]', {
                        deptName: p.selection.deptName,
                        deptId: p.selection.departmentId,
                        deptIdType: typeof p.selection.departmentId,
                        projectTitle: p.selection.projectTitle,
                        projectId: p.selection.projectId,
                        projectIdType: typeof p.selection.projectId,
                        okrId: p.selection.okrId,
                        progressOkrId: p.selection.progressOkrId,
                        companyId: p.selection.companyId,
                        strategyId: p.selection.strategyId,
                        di: p.di,
                        pi: p.pi,
                        timestamp: new Date().toISOString(),
                      });
                      setDeptOpen({ open: false, di: null });
                      const sel2: SelectedExecutionItem = { ...p.selection, di: p.di, pi: p.pi };
                      void openExecutionSelection(sel2);
                    }}
                    className="rounded-2xl border border-black/10 bg-white hover:bg-gray-50 p-4 text-left shadow-sm transition"
                  >
                    <div className="text-sm font-semibold text-gray-900">{String(p.title ?? '（無題）')}</div>
                    <div className="text-xs text-gray-500 mt-1">
                      {p.selection.objective || (p.selection.keyResults?.length ?? 0) > 0 ? 'クリックで「実行支援」' : 'OKR未設定'}
                    </div>
                  </button>
                ))
              ) : (
                <div className="text-sm text-gray-600">プロジェクトがありません。</div>
              )}
            </div>
          </section>
        </div>
      </ModalShell>

    </main>
  );
}
export default function ExecutionPage() {
  return (
    <StrategyGuard mode="view" showReadOnlyBanner={false}>
      <ExecutionPageContent />
    </StrategyGuard>
  );
}
