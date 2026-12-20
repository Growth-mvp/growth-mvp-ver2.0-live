'use client';

import { DragEvent, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import AdminGuard from '@/app/admin/AdminGuard';
import { useUserStore } from '@/store/userStore';
import { safeGetSession } from '@/utils/supabase/client';
import { defaultCompanyKnowledgeAudience, type CompanyKnowledgeRow, type CompanyKnowledgeKind } from '@/lib/companyKnowledge/schema';
import { buildSurveyAggregateChunk, formatSurveyNumericQuestion, withSurveyDirection, type SurveyMetrics, type SurveyNumericQuestion, type SurveyDirection } from '@/lib/companyKnowledge/surveyAnalytics';
import { classifyChunkSafety } from '@/lib/companyKnowledge/safety';

const inputClass = 'w-full rounded-md border border-gray-300 px-3 py-2 text-sm';
const dateInDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const today = dateInDays(0);
const splitLines = (value: string) => value.split(/[\n,、]/u).map((item) => item.trim()).filter(Boolean);
const roleLabel: Record<string, string> = { admin: '管理者', manager: '管理職', member: '一般社員' };
const kindLabel: Record<CompanyKnowledgeKind, string> = { official_policy: '会社の正式方針', evaluation_criteria: '人事評価基準', survey_summary: '社員アンケート集計', organization_assessment_summary: '組織アセスメント集計', internal_regulation: '社内規程', other_internal_material: 'その他の社内資料' };
const statusLabel: Record<CompanyKnowledgeRow['approval_status'], string> = { draft: '下書き', approved: '承認済み', revoked: '承認取消' };
type TargetMember = { userId: string; role: string; job_title?: string | null; grade_label?: string | null; knowledge_target_verified_at?: string | null };
type ImportDraft = {
  kind: CompanyKnowledgeKind; title: string; summary: string; effectiveFrom: string | null; effectiveUntil: string | null;
  targetJobTitles: string[]; targetGrades: string[]; surveyName: string | null; surveyPeriodFrom: string | null;
  surveyPeriodUntil: string | null; surveyQuestions: string[]; targetPopulation: string | null; usageScope: string | null;
  sections: Array<{ heading: string; content: string; sourceRef: string }>;
  chunks: Array<{ heading: string; content: string; sourceRef: string }>;
  sourceLabel: string; warnings: string[]; detectedRows: number | null;
  populationCount: number | null; responseCount: number | null; aggregateConfirmed: boolean;
  audienceRoles: Array<'admin' | 'manager' | 'member'>; sharingConfirmed?: boolean; detailsReviewed: boolean;
  parseStatus: 'complete' | 'partial'; parseWarnings: string[];
  itemId?: string; contentVersion?: number; expiresAt?: string; topicKey?: string; requestId?: string;
  revisionOfTopicKey?: string;
  surveyMetrics?: SurveyMetrics; surveyGeneralizedTopics?: string; excludedSurveyChunkKeys?: string[];
  surveyChunkError?: string;
};
type ImportResult = { id: string; filename: string; status: string; error?: string; draft?: ImportDraft; file?: File; kindOptions?: CompanyKnowledgeKind[]; kindChoice?: CompanyKnowledgeKind };

function updateSurveyChunks(draft: ImportDraft): ImportDraft {
  if (draft.kind !== 'survey_summary' && draft.kind !== 'organization_assessment_summary') return draft;
  // Older drafts may predate structured metrics. Preserve their saved reviewed chunks; never replace them with an empty aggregate.
  if (!draft.surveyMetrics) return draft.itemId
    ? { ...draft, surveyChunkError: 'この保存済み下書きには再編集用の構造化集計がありません。既存の詳細情報は保持しました。設問集計を変更する場合は、元資料を再取り込みしてください。' }
    : draft;
  const facts = buildSurveyAggregateChunk({ surveyName: draft.surveyName, periodFrom: draft.surveyPeriodFrom, periodUntil: draft.surveyPeriodUntil,
    surveyQuestions: draft.surveyQuestions, targetPopulation: draft.targetPopulation, populationCount: draft.populationCount,
    responseCount: draft.responseCount, usageScope: draft.usageScope, sourceLabel: draft.sourceLabel, metrics: draft.surveyMetrics, generalizedTopics: draft.surveyGeneralizedTopics });
  const excluded = new Set(draft.excludedSurveyChunkKeys ?? []);
  const otherChunks = draft.chunks.filter((chunk) => !chunk.sourceRef.startsWith('survey:'));
  return { ...draft, surveyChunkError: undefined, chunks: [...otherChunks, ...facts.filter((chunk) => !excluded.has(chunk.sourceRef))] };
}

function tryUpdateSurveyChunks(draft: ImportDraft): ImportDraft {
  try { return updateSurveyChunks(draft); }
  catch (error) { return { ...draft, surveyChunkError: error instanceof Error ? error.message : 'アンケート集計チャンクを生成できませんでした。' }; }
}

function importSafetyCounts(draft: ImportDraft) {
  const survey = draft.kind === 'survey_summary' || draft.kind === 'organization_assessment_summary';
  const held = draft.chunks.filter((chunk) => classifyChunkSafety({ heading: chunk.heading, content: chunk.content, survey }) === 'held').length;
  return { held, safe: draft.chunks.length - held };
}

function batchBlockReason(draft: ImportDraft) {
  if ((draft.kind === 'survey_summary' || draft.kind === 'organization_assessment_summary') && (!draft.surveyMetrics || (!draft.surveyMetrics.numericQuestions.length && !draft.surveyMetrics.freeTextQuestions.length))) {
    return '検索用の集計情報が不足しています。詳細を確認・編集から設問別集計を補ってください。';
  }
  if (draft.surveyChunkError) return `集計チャンクを作成できません。${draft.surveyChunkError}`;
  return null;
}

export default function CompanyKnowledgeAdminPage() {
  const companyId = useUserStore((state) => state.companyId);
  const userId = useUserStore((state) => state.user?.id ?? null);
  const isLoggedIn = useUserStore((state) => state.isLoggedIn);
  const [items, setItems] = useState<CompanyKnowledgeRow[]>([]);
  const [members, setMembers] = useState<TargetMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [kind, setKind] = useState<CompanyKnowledgeKind>('official_policy');
  const [sourceKind, setSourceKind] = useState<'' | 'official_policy' | 'evaluation_criteria' | 'survey_summary' | 'other_internal_material'>('');
  const [importResults, setImportResults] = useState<ImportResult[]>([]);
  const [activeImportId, setActiveImportId] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [batchRegistering, setBatchRegistering] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadKindRef = useRef<CompanyKnowledgeKind>('official_policy');
  const pendingReplacementTopic = useRef<string | null>(null);
  const [replacementTopicKey, setReplacementTopicKey] = useState<string | null>(null);
  const [viewItemId, setViewItemId] = useState<string | null>(null);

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

  useEffect(() => {
    setImportResults([]);
    setActiveImportId(null);
    setPasteText('');
  }, [companyId, userId, isLoggedIn]);

  async function analyzeFile(file: File, id = crypto.randomUUID(), confirmedKind?: CompanyKnowledgeKind) {
    setImportResults((current) => current.some((entry) => entry.id === id)
      ? current.map((entry) => entry.id === id ? { ...entry, filename: file.name, status: '読み取り中', error: undefined, kindOptions: undefined } : entry)
      : [...current, { id, filename: file.name, status: '読み取り中', file }]);
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token || !companyId) throw new Error('ログインまたは会社を確認できません。');
      const form = new FormData();
      form.set('companyId', companyId);
      if (confirmedKind) form.set('sourceKind', confirmedKind);
      form.set('file', file);
      const response = await fetch('/api/admin/company-knowledge/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === 'analysis_unavailable' ? 'AI解析を利用できません。'
        : body.error === 'ocr_unsupported' ? '画像のみのPDFはOCR未対応です。テキスト付き資料またはOCR済みPDFを用意してください。'
          : body.error === 'unsupported_file_type' ? '対応形式とファイルのMIMEタイプを確認してください。'
            : body.error === 'file_limits_exceeded' ? 'ファイルサイズ・ページ数・行数などの上限を超えています。'
              : body.error === 'pdf_parse_failed' ? 'PDF解析に失敗しました。テキスト付きPDFかOCR済みPDFで再試行してください。'
                : body.error === 'xlsx_parse_failed' ? 'Excel解析に失敗しました。ブックを開いて再保存し、暗号化・破損・マクロを含まないXLSXで再試行してください。'
                  : body.error === 'structured_output_invalid' ? 'AIの構造化結果を確認できませんでした。資料種別と内容を確認して再試行してください。'
              : '読み取りに失敗しました。ファイル形式・内容を確認してください。');
      if (body.status === 'kind_review_required') {
        setImportResults((current) => current.map((entry) => entry.id === id ? { ...entry, status: '資料種別を選択', file, kindOptions: body.options } : entry));
        return;
      }
      if (body.status === 'needs_review') {
        setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '要修正', error: body.blockedReason } : item));
        return;
      }
      const candidate = body.draft as Partial<ImportDraft>;
      const draft: ImportDraft = {
        ...candidate,
        targetJobTitles: Array.isArray(candidate.targetJobTitles) ? candidate.targetJobTitles : [],
        targetGrades: Array.isArray(candidate.targetGrades) ? candidate.targetGrades : [],
        surveyQuestions: Array.isArray(candidate.surveyQuestions) ? candidate.surveyQuestions : [],
        sections: Array.isArray(candidate.sections) ? candidate.sections : [],
        chunks: Array.isArray(candidate.chunks) ? candidate.chunks : [],
        warnings: Array.isArray(candidate.warnings) ? candidate.warnings : [],
        parseStatus: candidate.parseStatus === 'partial' ? 'partial' : 'complete',
        parseWarnings: Array.isArray(candidate.parseWarnings) ? candidate.parseWarnings : [],
        audienceRoles: defaultCompanyKnowledgeAudience(candidate.kind ?? 'other_internal_material'), detailsReviewed: false, populationCount: candidate.populationCount ?? null, responseCount: candidate.responseCount ?? null, aggregateConfirmed: false,
      } as ImportDraft;
      setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '確認待ち', draft: tryUpdateSurveyChunks(draft) } : item));
    } catch (error) {
      setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '読み取り失敗', error: error instanceof Error ? error.message : '読み取りに失敗しました。' } : item));
    }
  }

  async function analyzeFiles(files: FileList | File[], confirmedKind?: CompanyKnowledgeKind, revisionOfTopicKey?: string | null) {
    const selected = Array.from(files).slice(0, revisionOfTopicKey ? 1 : 12);
    if (revisionOfTopicKey && files.length > 1) setMessage('差し替えは1資料ずつ行います。先頭のファイルだけを差し替え候補にしました。');
    if (files.length > 12) setMessage('1回に選べるファイルは12件までです。');
    setImportBusy(true);
    for (const file of selected) {
      const id = crypto.randomUUID();
      await analyzeFile(file, id, confirmedKind);
      if (revisionOfTopicKey) {
        setImportResults((current) => current.map((entry) => entry.id === id && entry.draft
          ? { ...entry, draft: { ...entry.draft, revisionOfTopicKey } } : entry));
      }
    } // per-file failures do not discard other results
    setImportBusy(false);
    if (fileInput.current) fileInput.current.value = '';
    if (revisionOfTopicKey) { pendingReplacementTopic.current = null; setReplacementTopicKey(null); }
  }

  async function analyzePastedText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pasteText.trim() || !companyId) return;
    const id = crypto.randomUUID();
    const filename = '貼り付けた文章';
    setImportResults((current) => [...current, { id, filename, status: '読み取り中' }]);
    setImportBusy(true);
    try {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      if (!sourceKind) { setMessage('外部AIへ送る前に、貼り付けた文章の種類を選んでください。'); return; }
      const form = new FormData(); form.set('companyId', companyId); form.set('text', pasteText); form.set('sourceKind', sourceKind);
      const response = await fetch('/api/admin/company-knowledge/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form, cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error('文章の読み取りに失敗しました。');
      if (body.status === 'needs_review') setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '要修正', error: body.blockedReason } : item));
      else {
        const candidate = body.draft as Partial<ImportDraft>;
        const draft: ImportDraft = {
          ...candidate,
          targetJobTitles: Array.isArray(candidate.targetJobTitles) ? candidate.targetJobTitles : [],
          targetGrades: Array.isArray(candidate.targetGrades) ? candidate.targetGrades : [],
          surveyQuestions: Array.isArray(candidate.surveyQuestions) ? candidate.surveyQuestions : [],
          sections: Array.isArray(candidate.sections) ? candidate.sections : [],
          chunks: Array.isArray(candidate.chunks) ? candidate.chunks : [],
          warnings: Array.isArray(candidate.warnings) ? candidate.warnings : [],
          audienceRoles: defaultCompanyKnowledgeAudience(candidate.kind ?? 'other_internal_material'), detailsReviewed: false, populationCount: candidate.populationCount ?? null, responseCount: candidate.responseCount ?? null, aggregateConfirmed: false,
        } as ImportDraft;
        setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '確認待ち', draft: tryUpdateSurveyChunks(draft) } : item));
      }
      setPasteText('');
    } catch (error) {
      setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '読み取り失敗', error: error instanceof Error ? error.message : '読み取りに失敗しました。' } : item));
    } finally { setImportBusy(false); }
  }

  function updateImportDraft(id: string, updates: Partial<ImportDraft>) {
    const surveySourceChanged = ['surveyName', 'surveyPeriodFrom', 'surveyPeriodUntil', 'surveyQuestions', 'targetPopulation', 'usageScope', 'populationCount', 'responseCount', 'surveyMetrics', 'surveyGeneralizedTopics', 'sourceLabel'].some((key) => key in updates);
    setImportResults((current) => current.map((item) => {
      if (item.id !== id || !item.draft) return item;
      const removedSurveyKeys = updates.chunks
        ? item.draft.chunks.filter((chunk) => chunk.sourceRef.startsWith('survey:') && !updates.chunks?.some((nextChunk) => nextChunk.sourceRef === chunk.sourceRef)).map((chunk) => chunk.sourceRef)
        : [];
      let next: ImportDraft = { ...item.draft, ...updates,
        ...(removedSurveyKeys.length ? { excludedSurveyChunkKeys: [...new Set([...(item.draft.excludedSurveyChunkKeys ?? []), ...removedSurveyKeys])] } : {}),
        ...(updates.chunks || surveySourceChanged ? { detailsReviewed: false } : {}) };
      if (surveySourceChanged && !('chunks' in updates)) {
        next = tryUpdateSurveyChunks(next);
      }
      return { ...item, draft: next };
    }));
  }

  function openStoredDraft(item: CompanyKnowledgeRow, asRevision = false) {
    const storedChunks = item.knowledge_chunks ?? [];
    const draft = {
      kind: item.kind, title: item.title, summary: item.summary, effectiveFrom: item.effective_from, effectiveUntil: item.effective_until,
      targetJobTitles: item.target_job_titles, targetGrades: item.target_grades, surveyName: item.survey_name,
      surveyPeriodFrom: item.survey_period_from, surveyPeriodUntil: item.survey_period_until,
      surveyQuestions: item.survey_questions ?? [], targetPopulation: item.target_population, usageScope: item.usage_scope,
      sections: [], chunks: storedChunks.map((chunk) => ({ heading: chunk.heading, content: chunk.content, sourceRef: chunk.source_ref })),
      sourceLabel: item.source_label, warnings: [], detectedRows: null,
      populationCount: item.population_count, responseCount: item.response_count, aggregateConfirmed: true,
      audienceRoles: item.audience_roles as ImportDraft['audienceRoles'],
      sharingConfirmed: item.audience_roles.some((role) => role !== 'admin'),
      parseStatus: item.parse_status === 'complete' ? 'complete' : 'partial', parseWarnings: item.parse_warnings ?? (item.parse_status === 'unknown' ? ['旧資料は解析範囲を記録していません。完全な解析を確認するには原本を再添付してください。'] : []),
      detailsReviewed: storedChunks.length === 0 || storedChunks.every((chunk) => chunk.reviewed),
      ...(!asRevision ? { itemId: item.id, contentVersion: item.content_version ?? 1 } : {}),
      surveyMetrics: item.survey_metrics?.metrics,
      surveyGeneralizedTopics: item.survey_metrics?.generalizedTopics,
      excludedSurveyChunkKeys: item.survey_metrics?.excludedChunkKeys ?? [],
      expiresAt: item.expires_at,
      ...(asRevision ? { revisionOfTopicKey: item.topic_key } : {}),
    } as ImportDraft;
    const entryId = asRevision ? `share-${crypto.randomUUID()}` : item.id;
    setImportResults((current) => [...current.filter((entry) => entry.id !== entryId), { id: entryId, filename: item.source_label, status: asRevision ? '共有範囲の変更候補' : '確認中', draft }]);
    setActiveImportId(entryId);
  }

  async function saveImport(item: ImportResult, approve: boolean) {
    if (!companyId || !item.draft) return;
    const draft = item.draft;
    if (draft.surveyChunkError) { setMessage(draft.surveyChunkError); return; }
    const isSurvey = draft.kind === 'survey_summary' || draft.kind === 'organization_assessment_summary';
    setMessage('');
    setSaving(true);
    try {
      const { ok, data } = await safeGetSession(); const token = ok ? data?.session?.access_token : null;
      if (!token) throw new Error('ログインセッションを確認できません。');
      const existing = draft.itemId ? items.find((entry) => entry.id === draft.itemId) : undefined;
      const revision = !draft.itemId && draft.revisionOfTopicKey
        ? items.filter((entry) => entry.topic_key === draft.revisionOfTopicKey).sort((a, b) => b.version_no - a.version_no)[0]
        : undefined;
      // New imports always get an independent opaque key. A revision is possible only
      // after the administrator explicitly selects an existing topic in the review UI.
      // Identity values are fixed on the first attempt so a retry sends the same request.
      const topicKey = draft.topicKey ?? existing?.topic_key ?? revision?.topic_key ?? `import.${crypto.randomUUID()}`;
      const versionNo = draft.itemId ? existing?.version_no ?? 1 : revision ? revision.version_no + 1 : 1;
      const expiresAt = draft.expiresAt ?? new Date(Date.now() + 365 * 86400000).toISOString();
      const requestId = draft.requestId ?? crypto.randomUUID();
      if (!draft.topicKey || !draft.expiresAt || !draft.requestId) updateImportDraft(item.id, { topicKey, expiresAt, requestId });
      const payload = {
          companyId, topicKey, kind: draft.kind, title: draft.title, summary: draft.summary, versionNo,
          effectiveFrom: draft.effectiveFrom || null, effectiveUntil: draft.effectiveUntil || null, expiresAt,
          sourceLabel: draft.sourceLabel, audienceRoles: draft.audienceRoles, sharingConfirmed: draft.sharingConfirmed === true,
          targetJobTitles: draft.targetJobTitles, targetGrades: draft.targetGrades,
          surveyName: draft.surveyName, surveyPeriodFrom: draft.surveyPeriodFrom, surveyPeriodUntil: draft.surveyPeriodUntil,
          surveyQuestions: draft.surveyQuestions, targetPopulation: draft.targetPopulation,
          populationCount: isSurvey ? draft.populationCount : null,
          responseCount: isSurvey ? draft.responseCount : null,
          surveyMetrics: isSurvey && draft.surveyMetrics ? { metrics: draft.surveyMetrics, generalizedTopics: draft.surveyGeneralizedTopics ?? '', excludedChunkKeys: draft.excludedSurveyChunkKeys ?? [] } : null,
          parseStatus: draft.parseStatus, parseWarnings: draft.parseWarnings,
          usageScope: draft.usageScope, aggregateConfirmed: draft.aggregateConfirmed,
          // Only a deliberate detail-list review can mark chunks searchable.
          knowledgeChunksReviewed: draft.detailsReviewed,
          knowledgeChunks: draft.chunks,
          ...(draft.itemId ? { itemId: draft.itemId, expectedContentVersion: draft.contentVersion } : { requestId }),
      };
      const response = await fetch(draft.itemId ? `/api/admin/company-knowledge/${draft.itemId}` : '/api/admin/company-knowledge', {
        method: draft.itemId ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(draft.itemId ? { ...payload, action: 'edit_draft' } : payload),
      });
      const body = await response.json();
      if (!response.ok && body.item?.id) updateImportDraft(item.id, { itemId: body.item.id, contentVersion: body.contentVersion ?? body.item.content_version ?? draft.contentVersion ?? 1 });
      if (!response.ok) throw new Error(body.error === 'parse_coverage_save_failed' ? '下書きは保存されましたが、解析範囲の記録に失敗しました。保存済みの同じ資料を再試行してください。' : body.error === 'version_exists' ? '同じ版が既に登録されています。登録済み一覧を再読み込みしてください。' : body.error === 'content_version_conflict' ? '内容が更新されています。一覧を再読み込みして、最新の内容を確認してください。' : '下書きを保存できませんでした。入力を確認してください。');
      const savedItemId = draft.itemId ?? body.item.id;
      const savedContentVersion = draft.itemId ? body.contentVersion : body.item.content_version;
      // Keep the persisted draft identity if approval fails so retry edits/approves
      // the same row instead of creating another draft.
      if (!draft.itemId) updateImportDraft(item.id, { itemId: savedItemId, contentVersion: savedContentVersion });
      if (approve) {
        const approved = await fetch(`/api/admin/company-knowledge/${savedItemId}`, {
          method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyId, action: 'approve', expectedContentVersion: savedContentVersion }),
        });
        if (!approved.ok) throw new Error(approved.status === 409 ? '下書きは保存済みですが、内容が更新されているか詳細未確認です。内容を確認して再試行してください。' : '下書きは保存済みですが承認に失敗しました。入力を保持したまま再試行できます。');
      }
      const held = Number(body.heldChunkCount ?? 0);
      setImportResults((current) => current.map((entry) => entry.id === item.id ? { ...entry, status: approve ? `${draft.parseStatus === 'partial' ? '登録済み（一部のみ参照可能）' : '登録済み'}${held ? `・安全性保留 ${held}件` : ''}` : '下書き保存済み', draft: undefined } : entry));
      setActiveImportId(null); setMessage(approve ? held ? `資料を登録しました。安全性を判定できない詳細${held}件は保留しました。` : '資料を登録しました。要約と安全な詳細情報を検索に利用します。' : '資料を下書き保存しました。承認前は検索に使われません。');
      await loadItems();
    } catch (error) {
      const errorText = error instanceof Error ? error.message : '登録できませんでした。';
      setMessage(errorText);
      setImportResults((current) => current.map((entry) => entry.id === item.id ? { ...entry, status: draft.itemId ? '保存済み・承認失敗' : '登録失敗', error: errorText } : entry));
    }
    finally { setSaving(false); }
  }

  async function registerSafeImports() {
    const candidates = importResults.filter((entry) => entry.draft && !entry.error && !batchBlockReason(entry.draft));
    if (!candidates.length) return;
    setBatchRegistering(true);
    try { for (const entry of candidates) await saveImport(entry, true); }
    finally { setBatchRegistering(false); }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragging(false); void analyzeFiles(event.dataTransfer.files); }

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
      const title = String(form.get('title') ?? '').trim();
      const currentVersion = items.filter((item) => item.title === title).sort((a, b) => b.version_no - a.version_no)[0];
      const generatedTopic = currentVersion?.topic_key ?? `manual.${title.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 56) || crypto.randomUUID().slice(0, 8)}`;
      const response = await fetch('/api/admin/company-knowledge', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId, topicKey: generatedTopic, kind, title, summary: form.get('summary'),
          versionNo: currentVersion ? currentVersion.version_no + 1 : 1, effectiveFrom: form.get('effectiveFrom'),
          effectiveUntil: form.get('effectiveUntil') || null,
          expiresAt: new Date(`${form.get('expiresAt')}T23:59:59+09:00`).toISOString(),
          sourceLabel: form.get('sourceLabel'), audienceRoles: defaultCompanyKnowledgeAudience(kind),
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
          body: JSON.stringify({ companyId, action, ...(action === 'approve' ? { expectedContentVersion: item.content_version ?? 1 } : {}) }),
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

  const categories: Array<{ kind: 'official_policy' | 'evaluation_criteria' | 'survey_summary'; title: string; help: string }> = [
    { kind: 'official_policy', title: '経営方針・経営戦略', help: '理念、ビジョン、重点施策、経営計画など' },
    { kind: 'evaluation_criteria', title: '人事評価制度・評価基準', help: '職種別・等級別の評価項目や配点など' },
    { kind: 'survey_summary', title: '社員アンケート', help: '個人回答は除き、匿名化した集計と傾向を登録します' },
  ];
  const inputFiles = (files: FileList | null) => {
    if (!files?.length) return;
    void analyzeFiles(files, uploadKindRef.current, pendingReplacementTopic.current);
  };
  function selectUploadArea(uploadKind: CompanyKnowledgeKind, replaceTopic?: string) {
    setKind(uploadKind);
    uploadKindRef.current = uploadKind;
    pendingReplacementTopic.current = replaceTopic ?? null;
    setReplacementTopicKey(replaceTopic ?? null);
    fileInput.current?.click();
  }
  const knowledgeStatus = (item: CompanyKnowledgeRow) => {
    if (item.approval_status === 'revoked') return '参照停止中';
    if (item.approval_status === 'draft') return '承認前・AI参照対象外';
    if (item.parse_status === 'partial') return 'AI参照中（一部のみ）';
    if (!item.parse_status || item.parse_status === 'unknown') return 'AI参照中（解析範囲未記録）';
    return 'AI参照中';
  };
  return <AdminGuard><main className="mx-auto max-w-6xl space-y-6 p-6">
    <header>
      <h1 className="text-2xl font-bold">会社ナレッジ</h1>
      <p className="mt-2 text-sm text-gray-600">資料を添付すると、AIが読み取り・安全検査・検索用整理を行います。安全に処理できた要約と詳細は、登録後にAI経営コンサルタントが相談に応じて参照します。原本とアンケート回答原文は保存・検索しません。</p>
    </header>
    {message && <p role="status" className="rounded border bg-gray-50 p-3 text-sm">{message}</p>}
    <input ref={fileInput} className="sr-only" type="file" multiple accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt" onChange={(event) => inputFiles(event.currentTarget.files)} />
    <section aria-label="資料カテゴリ" className="grid grid-cols-1 gap-4">
      {categories.map((category) => <section key={category.kind} className="flex min-h-80 flex-col gap-3 rounded-xl border bg-white p-5">
        <div><h2 className="text-lg font-semibold">{category.title}</h2><p className="mt-1 text-sm text-gray-600">{category.help}</p></div>
        <div onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); void analyzeFiles(event.dataTransfer.files, category.kind, replacementTopicKey); }}
          className={`rounded-lg border-2 border-dashed p-5 text-center ${dragging ? 'border-blue-600 bg-blue-50' : 'border-slate-300'}`}>
          <p className="text-sm font-medium">複数の資料をここへドロップ</p>
          <p className="mt-1 text-xs text-gray-500">PDF・DOCX・XLSX・CSV・TXT。カテゴリはこの欄から設定します。</p>
          <button type="button" disabled={importBusy} onClick={() => selectUploadArea(category.kind)} className="mt-3 rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">資料を添付</button>
        </div>
        <button type="button" onClick={() => { setSourceKind(category.kind); setShowPaste((open) => !open); setPasteText(''); }} className="self-start text-sm font-medium text-blue-800">文章を貼り付ける</button>
        {showPaste && sourceKind === category.kind && <form onSubmit={(event) => void analyzePastedText(event)} className="space-y-2">
          <textarea className={inputClass} rows={4} maxLength={50000} value={pasteText} onChange={(event) => setPasteText(event.target.value)} placeholder="資料本文を貼り付けます（最大50,000文字）" />
          <button disabled={importBusy || !pasteText.trim()} className="rounded border px-3 py-2 text-sm disabled:opacity-50">AIで整理する</button>
        </form>}
        <div className="mt-1 flex-1 space-y-2 border-t pt-3">
          <h3 className="text-sm font-semibold">登録済み資料</h3>
          {loading ? <p className="text-sm text-gray-500">読み込み中…</p> : items.filter((item) => item.kind === category.kind).length === 0
            ? <p className="text-sm text-gray-500">登録資料はありません。</p>
            : items.filter((item) => item.kind === category.kind).map((item) => <article key={item.id} className="rounded border p-3">
              <div className="flex items-start justify-between gap-2"><div><h4 className="text-sm font-medium">{item.title}</h4><p className="text-xs text-gray-500">第{item.version_no}版 · {item.audience_roles.map((role) => roleLabel[role] ?? role).join('・')}</p></div><span className={`shrink-0 rounded px-2 py-1 text-xs ${item.approval_status === 'approved' ? 'bg-green-50 text-green-800' : 'bg-slate-100 text-slate-700'}`}>{knowledgeStatus(item)}</span></div>
              {item.parse_status === 'partial' && <ul className="mt-2 list-disc pl-4 text-xs text-amber-900">{(item.parse_warnings ?? []).map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
              {item.parse_status === 'unknown' && <p className="mt-2 text-xs text-amber-800">旧資料の解析範囲は記録されていません。確認するには原本を再添付してください。</p>}
              <div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={() => setViewItemId(item.id)} className="rounded border px-2 py-1 text-xs">内容を確認</button>
                {item.approval_status === 'approved' && <><button type="button" onClick={() => openStoredDraft(item, true)} className="rounded border px-2 py-1 text-xs">共有範囲を変更</button><button type="button" disabled={importBusy} onClick={() => selectUploadArea(category.kind, item.topic_key)} className="rounded border px-2 py-1 text-xs disabled:opacity-50">資料を差し替え</button><button type="button" onClick={() => void act(item, 'revoke')} className="rounded border px-2 py-1 text-xs">参照停止</button></>}
                <button type="button" onClick={() => void act(item, 'delete')} className="rounded border border-red-300 px-2 py-1 text-xs text-red-700">削除</button></div>
            </article>)}
        </div>
      </section>)}
    </section>
    {replacementTopicKey && <p className="rounded border border-blue-200 bg-blue-50 p-3 text-sm">差し替え対象を選択中です。添付した資料は指定した資料の次の版として登録します。別の資料なら「差し替え」を解除して通常の添付を選んでください。</p>}
    {importResults.some((entry) => entry.draft?.revisionOfTopicKey && entry.status === '共有範囲の変更候補') && <p className="rounded border border-blue-200 bg-blue-50 p-3 text-sm">共有範囲の変更は次の版として保存します。登録が完了すると旧版は検索対象から外れます。原本の再添付は不要です。</p>}
    {importResults.length > 0 && <section aria-label="解析した資料" className="space-y-3 rounded-xl border bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-semibold">解析した資料</h2><p className="text-sm text-gray-600">資料名・種別・要点・AI回答への利用範囲を確認できます。通常の安全な資料は登録ボタン一度で承認・登録します。</p></div>
        <button disabled={batchRegistering || saving || !importResults.some((entry) => entry.draft && !entry.error && !batchBlockReason(entry.draft))} onClick={() => void registerSafeImports()} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{batchRegistering ? '一括登録中…' : '安全な資料をまとめて登録'}</button></div>
      {importBusy && <p role="status" className="text-sm">読み取り中…</p>}
      {importResults.map((entry) => {
        const draft = entry.draft;
        if (!draft) return <article key={entry.id} className="rounded border p-3 text-sm"><div className="flex justify-between gap-2"><strong>{entry.filename}</strong><span>{entry.status}</span></div>{entry.error && <p role="alert" className="mt-1 text-red-800">{entry.error}</p>}</article>;
        const safety = importSafetyCounts(draft);
        const blockReason = batchBlockReason(draft);
        const summaryPoints = draft.summary.split(/[\n。]+/u).map((line) => line.trim().replace(/^[-・*]\s*/u, '')).filter(Boolean).slice(0, 3);
        return <article key={entry.id} className="space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1"><h3 className="font-semibold">{draft.title || entry.filename}</h3><p className="text-xs text-gray-600">{kindLabel[draft.kind]} · {entry.filename}</p><ul className="mt-2 list-disc pl-5 text-sm">{summaryPoints.map((line, index) => <li key={index}>{line}</li>)}</ul></div><button type="button" aria-label={`${entry.filename}を登録対象から除外`} onClick={() => setImportResults((current) => current.filter((item) => item.id !== entry.id))} className="rounded border px-2 py-1 text-xs">除外</button></div>
          <div className="flex flex-wrap items-center gap-2 text-xs"><span className={`rounded px-2 py-1 ${blockReason ? 'bg-red-50 text-red-800' : draft.parseStatus === 'partial' || safety.held ? 'bg-amber-50 text-amber-900' : 'bg-green-50 text-green-800'}`}>{blockReason ? '確認が必要' : draft.parseStatus === 'partial' ? '一部のみ参照可能' : safety.held ? `一部保留 ${safety.held}件` : '登録可能'}</span><span>安全な詳細 {safety.safe}件</span><span>AI回答には要約と安全な詳細が使われます</span></div>
          {draft.parseWarnings.length > 0 && <div className="rounded bg-amber-50 p-3 text-xs text-amber-950"><strong>解析できていない範囲があります。</strong><ul className="mt-1 list-disc pl-4">{draft.parseWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
          {blockReason && <p role="alert" className="text-sm text-red-800">{blockReason}</p>}
          <details className="rounded border p-3"><summary className="cursor-pointer text-sm font-medium">内容・詳細・利用範囲を確認または編集（任意）</summary>
            <div className="mt-3 space-y-3"><label className="block space-y-1 text-sm">AIが整理した内容<textarea aria-label={`${entry.filename}の要約`} className={inputClass} rows={4} value={draft.summary} onChange={(event) => updateImportDraft(entry.id, { summary: event.target.value })} /></label>
              <label className="inline-flex items-center gap-2 text-sm">AI回答に利用できる範囲<select className="rounded border px-2 py-1" value={draft.audienceRoles.includes('member') ? 'all' : draft.audienceRoles.includes('manager') ? 'manager' : 'admin'} onChange={(event) => updateImportDraft(entry.id, { audienceRoles: (event.target.value === 'all' ? ['admin', 'manager', 'member'] : event.target.value === 'manager' ? ['admin', 'manager'] : ['admin']) as ImportDraft['audienceRoles'], sharingConfirmed: event.target.value !== 'admin' })}><option value="all">全社員</option><option value="manager">管理職以上</option><option value="admin">管理者のみ</option></select></label>
              {draft.surveyMetrics && <section className="space-y-2 rounded bg-slate-50 p-3 text-xs"><h4 className="font-semibold">アンケートの検出集計</h4><p>データ行数 {draft.surveyMetrics.dataRowCount}（回答人数と同じとは限りません） · 資料から確認できた回答数 {draft.responseCount ?? '未確認'}</p>{draft.surveyMetrics.numericQuestions.map((metric, index) => <p key={index}>{formatSurveyNumericQuestion(metric)}</p>)}{draft.surveyMetrics.freeTextQuestions.map((metric, index) => <p key={`free-${index}`}>{metric.question}: 有効回答{metric.validAnswers}件 · {metric.withheld ? '少数回答等のため保留' : metric.themes.map((theme) => `${theme.theme} ${theme.count}/${metric.validAnswers}件`).join('、') || '一般化テーマなし'}</p>)}</section>}
              <section className="space-y-2"><h4 className="text-sm font-semibold">AI回答に利用する詳細情報（安全検査後）</h4>{draft.chunks.length === 0 ? <p className="text-xs text-gray-600">安全に利用できる詳細情報はありません。要約だけを参照します。</p> : draft.chunks.map((chunk, index) => <article key={index} className="rounded border p-2"><p className="text-xs font-medium">{chunk.heading} · {chunk.sourceRef}</p><textarea aria-label={`詳細情報${index + 1}`} className={`${inputClass} mt-1`} value={chunk.content} onChange={(event) => updateImportDraft(entry.id, { chunks: draft.chunks.map((value, itemIndex) => itemIndex === index ? { ...value, content: event.target.value } : value) })} /><button type="button" className="mt-1 rounded border px-2 py-1 text-xs" onClick={() => updateImportDraft(entry.id, { chunks: draft.chunks.filter((_value, itemIndex) => itemIndex !== index) })}>この情報を除外</button></article>)}</section>
              {draft.warnings.length > 0 && <ul className="list-disc pl-4 text-xs text-amber-900">{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
            </div>
          </details>
          <div className="flex items-center justify-between gap-3 border-t pt-3"><p className="text-xs text-gray-600">登録すると、この内容を管理者が承認した記録が残ります。安全性を判定できない詳細は保留します。</p><button disabled={saving || Boolean(blockReason)} onClick={() => void saveImport(entry, true)} className="shrink-0 rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? '登録中…' : '登録する'}</button></div>
        </article>;
      })}
    </section>}
    {viewItemId && (() => { const item = items.find((row) => row.id === viewItemId); if (!item) return null; return <div role="dialog" aria-modal="true" aria-labelledby="knowledge-item-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"><section className="max-h-[85vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl bg-white p-6 shadow-xl"><div className="flex items-start justify-between gap-3"><h2 id="knowledge-item-title" className="text-xl font-semibold">{item.title}</h2><button onClick={() => setViewItemId(null)} className="rounded border px-3 py-1 text-sm">閉じる</button></div><p className="text-sm text-gray-600">{kindLabel[item.kind]} · 第{item.version_no}版 · {knowledgeStatus(item)}</p><p className="whitespace-pre-wrap text-sm">{item.summary}</p>{(item.parse_warnings ?? []).map((warning, index) => <p key={index} className="rounded bg-amber-50 p-2 text-sm">{warning}</p>)}<h3 className="font-semibold">AIが参照できる詳細</h3>{(item.knowledge_chunks ?? []).filter((chunk) => chunk.auto_safety_status !== 'held' && (chunk.reviewed || chunk.auto_safety_status === 'safe')).map((chunk) => <article key={chunk.id} className="rounded border p-3"><h4 className="text-sm font-medium">{chunk.heading} · {chunk.source_ref}</h4><p className="mt-1 whitespace-pre-wrap text-sm">{chunk.content}</p></article>)}</section></div>; })()}
  </main></AdminGuard>;
}
