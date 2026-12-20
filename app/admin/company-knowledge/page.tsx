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
  audienceRoles: Array<'admin' | 'manager' | 'member'>; detailsReviewed: boolean;
  itemId?: string; contentVersion?: number; expiresAt?: string;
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
  const [manualAudienceRoles, setManualAudienceRoles] = useState<ImportDraft['audienceRoles']>(['admin', 'manager', 'member']);
  const [sourceKind, setSourceKind] = useState<'' | 'official_policy' | 'evaluation_criteria' | 'survey_summary' | 'other_internal_material'>('');
  const [importResults, setImportResults] = useState<ImportResult[]>([]);
  const [activeImportId, setActiveImportId] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [batchRegistering, setBatchRegistering] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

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
        audienceRoles: defaultCompanyKnowledgeAudience(candidate.kind ?? 'other_internal_material'), detailsReviewed: false, populationCount: candidate.populationCount ?? null, responseCount: candidate.responseCount ?? null, aggregateConfirmed: false,
      } as ImportDraft;
      setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '確認待ち', draft: tryUpdateSurveyChunks(draft) } : item));
    } catch (error) {
      setImportResults((current) => current.map((item) => item.id === id ? { ...item, status: '読み取り失敗', error: error instanceof Error ? error.message : '読み取りに失敗しました。' } : item));
    }
  }

  async function analyzeFiles(files: FileList | File[]) {
    const selected = Array.from(files).slice(0, 12);
    if (files.length > 12) setMessage('1回に選べるファイルは12件までです。');
    setImportBusy(true);
    for (const file of selected) await analyzeFile(file); // per-file failures do not discard other results
    setImportBusy(false);
    if (fileInput.current) fileInput.current.value = '';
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

  function openStoredDraft(item: CompanyKnowledgeRow) {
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
      detailsReviewed: storedChunks.length === 0 || storedChunks.every((chunk) => chunk.reviewed),
      itemId: item.id, contentVersion: item.content_version ?? 1,
      surveyMetrics: item.survey_metrics?.metrics,
      surveyGeneralizedTopics: item.survey_metrics?.generalizedTopics,
      excludedSurveyChunkKeys: item.survey_metrics?.excludedChunkKeys ?? [],
      expiresAt: item.expires_at,
    } as ImportDraft;
    setImportResults((current) => [...current.filter((entry) => entry.id !== item.id), { id: item.id, filename: item.source_label, status: '確認中', draft }]);
    setActiveImportId(item.id);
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
      const topicKey = existing?.topic_key ?? revision?.topic_key ?? `import.${crypto.randomUUID()}`;
      const versionNo = draft.itemId ? existing?.version_no ?? 1 : revision ? revision.version_no + 1 : 1;
      const expiresAt = draft.expiresAt ?? new Date(Date.now() + 365 * 86400000).toISOString();
      const payload = {
          companyId, topicKey, kind: draft.kind, title: draft.title, summary: draft.summary, versionNo,
          effectiveFrom: draft.effectiveFrom || null, effectiveUntil: draft.effectiveUntil || null, expiresAt,
          sourceLabel: draft.sourceLabel, audienceRoles: draft.audienceRoles,
          targetJobTitles: draft.targetJobTitles, targetGrades: draft.targetGrades,
          surveyName: draft.surveyName, surveyPeriodFrom: draft.surveyPeriodFrom, surveyPeriodUntil: draft.surveyPeriodUntil,
          surveyQuestions: draft.surveyQuestions, targetPopulation: draft.targetPopulation,
          populationCount: isSurvey ? draft.populationCount : null,
          responseCount: isSurvey ? draft.responseCount : null,
          surveyMetrics: isSurvey && draft.surveyMetrics ? { metrics: draft.surveyMetrics, generalizedTopics: draft.surveyGeneralizedTopics ?? '', excludedChunkKeys: draft.excludedSurveyChunkKeys ?? [] } : null,
          usageScope: draft.usageScope, aggregateConfirmed: draft.aggregateConfirmed,
          // Only a deliberate detail-list review can mark chunks searchable.
          knowledgeChunksReviewed: draft.detailsReviewed,
          knowledgeChunks: draft.chunks,
          ...(draft.itemId ? { itemId: draft.itemId, expectedContentVersion: draft.contentVersion } : {}),
      };
      const response = await fetch(draft.itemId ? `/api/admin/company-knowledge/${draft.itemId}` : '/api/admin/company-knowledge', {
        method: draft.itemId ? 'PATCH' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(draft.itemId ? { ...payload, action: 'edit_draft' } : payload),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error === 'version_exists' ? '同じ版が既に登録されています。登録済み一覧を再読み込みしてください。' : body.error === 'content_version_conflict' ? '内容が更新されています。一覧を再読み込みして、最新の内容を確認してください。' : '下書きを保存できませんでした。入力を確認してください。');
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
      setImportResults((current) => current.map((entry) => entry.id === item.id ? { ...entry, status: approve ? held ? `登録済み（一部保留 ${held}件）` : '登録済み' : '下書き保存済み', draft: undefined } : entry));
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
          sourceLabel: form.get('sourceLabel'), audienceRoles: manualAudienceRoles,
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
      setKind('official_policy'); setManualAudienceRoles(defaultCompanyKnowledgeAudience('official_policy'));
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

  const survey = kind === 'survey_summary' || kind === 'organization_assessment_summary';
  return <AdminGuard><main className="mx-auto max-w-5xl space-y-6 p-6">
    <header>
      <h1 className="text-2xl font-bold">会社ナレッジ管理</h1>
      <p className="mt-2 text-sm text-gray-600">正式方針・人事評価基準・管理者が確認した集計要約を登録します。個人査定、給与、アンケート回答原文、回答者名簿は登録できません。登録データは会社のDBに保持され、期限切れ・取消・削除後は検索対象から外れます。</p>
    </header>
    {message && <p role="status" className="rounded border bg-gray-50 p-3 text-sm">{message}</p>}
    <section className="space-y-4 rounded-lg border bg-white p-5">
      <div><h2 className="text-lg font-semibold">資料を取り込む</h2><p className="mt-1 text-sm text-gray-600">複数資料をまとめて追加できます。資料種別は安全なローカル判定で自動設定し、曖昧な資料だけ外部AIへ送る前に種別を選びます。アンケート回答原文や個人別回答は外部AIへ送らず、原本も保存しません。</p></div>
      {showPaste && <label className="block max-w-xl space-y-1 text-sm">貼り付け文の資料種別<select className={inputClass} value={sourceKind} onChange={(event) => setSourceKind(event.target.value as typeof sourceKind)}>
        <option value="">資料種別を確認してください</option><option value="official_policy">会社の経営方針・社内規程</option><option value="evaluation_criteria">人事評価基準</option><option value="survey_summary">社員アンケート・組織調査（自由記述を含む可能性）</option><option value="other_internal_material">その他の社内資料</option>
      </select><span className="text-xs text-gray-500">貼り付け文は外部AIへ送信する前に種別を選びます。</span></label>}
      <div onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}
        className={`rounded-lg border-2 border-dashed p-8 text-center ${dragging ? 'border-blue-600 bg-blue-50' : 'border-slate-300'}`}>
        <p className="font-medium">ここに資料をドラッグ＆ドロップ</p><p className="mt-1 text-sm text-gray-500">PDF・Word（DOCX）・Excel（XLSX）・PowerPoint（PPTX）・CSV・TXT。各ファイル4 MiB以下、最大12件を順番に処理します。</p>
        <input ref={fileInput} className="sr-only" type="file" multiple accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt" onChange={(event) => event.currentTarget.files && void analyzeFiles(event.currentTarget.files)} />
        <button type="button" onClick={() => fileInput.current?.click()} disabled={importBusy} className="mt-3 rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">ファイルを選択</button>
      </div>
      <button type="button" onClick={() => setShowPaste((value) => !value)} className="text-sm font-semibold text-blue-800">文章を直接貼り付ける</button>
      {showPaste && <form onSubmit={(event) => void analyzePastedText(event)} className="space-y-2"><textarea className={inputClass} rows={5} maxLength={50000} value={pasteText} onChange={(event) => setPasteText(event.target.value)} placeholder="資料本文を貼り付けます（最大50,000文字）" /><button disabled={importBusy || !pasteText.trim() || !sourceKind} className="rounded border px-3 py-2 text-sm disabled:opacity-50">AIで読み取る</button></form>}
      {importResults.length > 0 && <div className="space-y-2" aria-live="polite"><div className="flex items-center justify-between"><h3 className="font-semibold">取り込み結果</h3><button disabled={batchRegistering || saving || !importResults.some((entry) => entry.draft && !entry.error && !batchBlockReason(entry.draft))} onClick={() => void registerSafeImports()} className="rounded border px-3 py-1 text-sm disabled:opacity-50">{batchRegistering ? '一括登録中…' : '安全に解析できた資料を一括登録'}</button></div>{importResults.map((result) => <div key={result.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm"><span>{result.filename}</span><span>{result.status}{result.error ? ` — ${result.error}` : ''}</span>{result.kindOptions && <><select aria-label={`${result.filename}の資料種別`} className="rounded border px-2 py-1" value={result.kindChoice ?? ''} onChange={(event) => setImportResults((current) => current.map((entry) => entry.id === result.id ? { ...entry, kindChoice: event.target.value as CompanyKnowledgeKind } : entry))}><option value="">種別を選択</option>{result.kindOptions.map((option) => <option key={option} value={option}>{kindLabel[option]}</option>)}</select><button disabled={!result.kindChoice || !result.file || importBusy} onClick={() => result.file && result.kindChoice && void analyzeFile(result.file, result.id, result.kindChoice)} className="rounded border px-3 py-1 disabled:opacity-50">選択した種別で解析</button></>}{result.draft && <button onClick={() => setActiveImportId(result.id)} className="rounded border px-3 py-1">確認・編集</button>}</div>)}</div>}
      {importResults.some((entry) => entry.draft) && <section aria-label="一括登録の確認一覧" className="space-y-3 rounded-lg border bg-white p-4"><h3 className="font-semibold">登録前の一覧</h3><p className="text-xs text-gray-600">要点を確認し、利用範囲を資料ごとに変更できます。登録ボタンは管理者承認として記録します。</p>{importResults.filter((entry) => entry.draft).map((entry) => { const safety = importSafetyCounts(entry.draft!); const blockReason = batchBlockReason(entry.draft!); return <article key={`batch-${entry.id}`} className="space-y-2 rounded border p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1"><h4 className="font-medium">{entry.draft!.title || entry.filename}</h4><p className="text-xs text-gray-600">{kindLabel[entry.draft!.kind]} · {entry.filename}</p><ul className="mt-1 list-disc pl-5 text-sm">{entry.draft!.summary.split(/[\n。]+/u).map((line) => line.trim()).filter(Boolean).slice(0, 3).map((line, index) => <li key={index}>{line.replace(/^[-・*]\s*/u, '')}</li>)}</ul></div><button type="button" aria-label={`${entry.filename}を登録対象から除外`} onClick={() => setImportResults((current) => current.filter((item) => item.id !== entry.id))} className="rounded border px-2 py-1 text-xs">除外</button></div><div className="flex flex-wrap items-center gap-2 text-xs"><label className="flex items-center gap-2">利用範囲<select aria-label={`${entry.filename}の利用範囲`} className="rounded border px-2 py-1" value={entry.draft!.audienceRoles.includes('member') ? 'all' : entry.draft!.audienceRoles.includes('manager') ? 'manager' : 'admin'} onChange={(event) => updateImportDraft(entry.id, { audienceRoles: (event.target.value === 'all' ? ['admin', 'manager', 'member'] : event.target.value === 'manager' ? ['admin', 'manager'] : ['admin']) as ImportDraft['audienceRoles'] })}><option value="admin">管理者のみ</option><option value="manager">管理職以上</option><option value="all">全社員</option></select></label><span className={`rounded px-2 py-1 ${blockReason ? 'bg-red-50 text-red-800' : safety.held ? 'bg-amber-50 text-amber-900' : 'bg-green-50 text-green-800'}`}>{blockReason ? '要確認' : safety.held ? `一部保留 · 安全 ${safety.safe}件 / 保留 ${safety.held}件` : '登録可能'}</span><button type="button" onClick={() => setActiveImportId(entry.id)} className="rounded border px-2 py-1">詳細を確認・編集</button></div>{blockReason && <p role="status" className="text-xs text-red-800">{blockReason}</p>}</article>; })}</section>}
      {activeImportId && importResults.find((item) => item.id === activeImportId)?.draft && (() => {
        const item = importResults.find((entry) => entry.id === activeImportId)!; const draft = item.draft!;
        const isSurveyDraft = draft.kind === 'survey_summary' || draft.kind === 'organization_assessment_summary';
        return <div role="dialog" aria-modal="true" aria-labelledby="import-review-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"><section className="max-h-[90vh] w-full max-w-3xl space-y-4 overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
          <h3 id="import-review-title" className="text-xl font-semibold">AIが整理した資料を確認</h3>
          {message && <p role="alert" className="sticky top-0 z-10 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{message}</p>}
          <p className="text-sm text-gray-600">登録すると、要約と自動安全検査を通過した詳細情報がAI回答に利用されます。個人情報・回答原文・少数回答・根拠不明の情報は保留します。詳細は展開して編集・除外できます。自動安全検査と管理者の登録承認を記録し、詳細を個別確認した記録とは分けて管理します。</p>
          {draft.warnings.length > 0 && <ul className="list-disc rounded bg-amber-50 p-4 pl-8 text-sm text-amber-900">{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-sm">情報の種類<select className={inputClass} value={draft.kind} onChange={(e) => updateImportDraft(item.id, { kind: e.target.value as CompanyKnowledgeKind })}>{[['official_policy','会社の正式方針'],['evaluation_criteria','人事評価基準'],['survey_summary','社員アンケート'],['organization_assessment_summary','組織アセスメント'],['internal_regulation','社内規程'],['other_internal_material','その他の社内資料']].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="space-y-1 text-sm">資料名称<input className={inputClass} value={draft.title} maxLength={200} onChange={(e) => updateImportDraft(item.id, { title: e.target.value })} /></label>
            <label className="space-y-1 text-sm md:col-span-2">AIが整理した主要内容<textarea className={inputClass} rows={4} value={draft.summary} onChange={(e) => updateImportDraft(item.id, { summary: e.target.value })} /></label>
          </div>
          <details className="rounded border p-3"><summary className="cursor-pointer text-sm font-semibold">詳細を確認・編集</summary>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-sm">出所・資料名<input className={inputClass} value={draft.sourceLabel} maxLength={250} onChange={(e) => updateImportDraft(item.id, { sourceLabel: e.target.value })} /></label>
            {!draft.itemId && <label className="space-y-1 text-sm">改訂対象（新規資料は選択不要）<select className={inputClass} value={draft.revisionOfTopicKey ?? ''} onChange={(e) => updateImportDraft(item.id, { revisionOfTopicKey: e.target.value || undefined })}><option value="">新しい独立資料として登録</option>{Array.from(new Map(items.map((entry) => [entry.topic_key, entry])).values()).map((entry) => <option key={entry.topic_key} value={entry.topic_key}>{entry.title}（{kindLabel[entry.kind]}）</option>)}</select><span className="text-xs text-gray-500">同名・同じ出所でも自動で改訂扱いにはしません。</span></label>}
            <label className="space-y-1 text-sm">適用開始日（資料記載を確認）<input className={inputClass} type="date" value={draft.effectiveFrom ?? ''} onChange={(e) => updateImportDraft(item.id, { effectiveFrom: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">適用終了日<input className={inputClass} type="date" value={draft.effectiveUntil ?? ''} onChange={(e) => updateImportDraft(item.id, { effectiveUntil: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">対象職種<textarea className={inputClass} value={draft.targetJobTitles.join('\n')} onChange={(e) => updateImportDraft(item.id, { targetJobTitles: splitLines(e.target.value) })} /></label>
            <label className="space-y-1 text-sm">対象等級<textarea className={inputClass} value={draft.targetGrades.join('\n')} onChange={(e) => updateImportDraft(item.id, { targetGrades: splitLines(e.target.value) })} /></label>
          </div>
          </details>
          <label className="block space-y-1 rounded border p-3 text-sm">AI回答に利用できる範囲<select className={inputClass} value={draft.audienceRoles.includes('member') ? 'admin,manager,member' : draft.audienceRoles.includes('manager') ? 'admin,manager' : 'admin'} onChange={(event) => updateImportDraft(item.id, { audienceRoles: event.target.value.split(',') as ImportDraft['audienceRoles'] })}><option value="admin,manager,member">全社員</option><option value="admin,manager">管理職以上</option><option value="admin">管理者のみ</option></select>
            <p className="text-xs text-gray-500">正式方針、人事評価基準、アンケート集計は全社員が初期値です。職種・等級は閲覧制限に使いません。範囲を狭める場合は社内での理由を確認してください。</p>
          </label>
          <details className="rounded border p-3"><summary className="cursor-pointer text-sm font-semibold">調査・設問・適用期間・詳細情報</summary>
          {isSurveyDraft && <div className="grid gap-3 rounded bg-slate-50 p-4 md:grid-cols-2">
            <label className="space-y-1 text-sm">調査名<input className={inputClass} value={draft.surveyName ?? ''} onChange={(e) => updateImportDraft(item.id, { surveyName: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">対象母集団<input className={inputClass} value={draft.targetPopulation ?? ''} onChange={(e) => updateImportDraft(item.id, { targetPopulation: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">実施開始日<input className={inputClass} type="date" value={draft.surveyPeriodFrom ?? ''} onChange={(e) => updateImportDraft(item.id, { surveyPeriodFrom: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">実施終了日<input className={inputClass} type="date" value={draft.surveyPeriodUntil ?? ''} onChange={(e) => updateImportDraft(item.id, { surveyPeriodUntil: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm">対象人数（資料にある場合）<input className={inputClass} type="number" min={0} value={draft.populationCount ?? ''} onChange={(e) => updateImportDraft(item.id, { populationCount: e.target.value === '' ? null : Number(e.target.value) })} /></label>
            <label className="space-y-1 text-sm">回答人数（資料に明記された場合）<input className={inputClass} type="number" min={0} value={draft.responseCount ?? ''} onChange={(e) => updateImportDraft(item.id, { responseCount: e.target.value === '' ? null : Number(e.target.value) })} /></label>
            {draft.surveyChunkError && <p role="alert" className="text-sm font-medium text-red-700 md:col-span-2">{draft.surveyChunkError}</p>}
            <p className="text-sm md:col-span-2">データ行数: {draft.surveyMetrics?.dataRowCount ?? draft.detectedRows ?? '未検出'} · 回答人数: {draft.responseCount ?? '未確認'} · 自由記述は設問ごとに有効回答数を判定します。{draft.responseCount != null && draft.populationCount != null && draft.populationCount > 0 && draft.responseCount <= draft.populationCount ? ` 回答率（確認した人数から計算）: ${(draft.responseCount / draft.populationCount * 100).toFixed(1)}%` : ''}</p>
            {draft.surveyMetrics?.numericQuestions.map((metric, index) => <fieldset key={`numeric-${index}`} className="space-y-2 rounded border p-3 text-xs md:col-span-2"><legend className="px-1 font-medium">数値設問: {metric.question}</legend><p>有効回答{metric.count}件・平均{metric.mean}・尺度 {metric.scale ?? '不明'}</p><label className="mr-3">高得点の意味<select className="ml-2 rounded border px-2 py-1" value={metric.direction} onChange={(event) => { const direction = event.target.value as SurveyDirection; updateImportDraft(item.id, { surveyMetrics: { ...draft.surveyMetrics!, numericQuestions: draft.surveyMetrics!.numericQuestions.map((value, i) => i === index ? withSurveyDirection(value, direction, false) : value) } }); }}><option value="unknown">不明・未確認</option><option value="higher_positive">肯定側（高いほど良い）</option><option value="higher_negative">否定側（高いほど負担・不満が大きい）</option></select></label><label className="inline-flex items-center gap-2"><input type="checkbox" checked={metric.directionConfirmed} disabled={metric.direction === 'unknown'} onChange={(event) => updateImportDraft(item.id, { surveyMetrics: { ...draft.surveyMetrics!, numericQuestions: draft.surveyMetrics!.numericQuestions.map((value, i) => i === index ? withSurveyDirection(value, value.direction, event.target.checked) : value) } })} />尺度と方向性を資料で確認しました。</label><p>肯定率: {metric.favorablePercentage == null ? '未算出（尺度の方向性を確認してください）' : `${metric.favorablePercentage}%`} · 否定率: {metric.unfavorablePercentage == null ? '未算出' : `${metric.unfavorablePercentage}%`}</p></fieldset>)}
            {draft.surveyMetrics?.freeTextQuestions.map((metric, index) => <p key={`free-${index}`} className="text-xs md:col-span-2">{metric.question}: 有効回答{metric.validAnswers}件 · {metric.withheld ? '保留（少数回答または再識別リスク）' : `${metric.themes.map((theme) => `${theme.theme} ${theme.count}/${metric.validAnswers}件 (${theme.percentage}%)`).join('、') || '該当テーマなし'} · 未分類 ${metric.unclassifiedCount}件`}</p>)}
            <label className="space-y-1 text-sm">設問<textarea className={inputClass} value={draft.surveyQuestions.join('\n')} onChange={(e) => updateImportDraft(item.id, { surveyQuestions: splitLines(e.target.value) })} /></label>
            <label className="space-y-1 text-sm">利用範囲<input className={inputClass} value={draft.usageScope ?? ''} onChange={(e) => updateImportDraft(item.id, { usageScope: e.target.value || null })} /></label>
            <label className="space-y-1 text-sm md:col-span-2">固定分類に当てはまらない、個人が特定されない形に一般化した論点<textarea className={inputClass} rows={3} maxLength={1200} value={draft.surveyGeneralizedTopics ?? ''} onChange={(e) => updateImportDraft(item.id, { surveyGeneralizedTopics: e.target.value })} placeholder="自由記述の原文や社員を推測できる情報は入力せず、組織的な論点だけを一般化して記入します。" /></label>
          </div>}
          <section className="space-y-3 rounded border p-3"><h4 className="text-sm font-semibold">AIが回答に使用する詳細情報（{draft.chunks.length}件）</h4>
            {draft.chunks.length === 0 ? <p className="text-xs text-gray-600">詳細情報はありません。AI回答には要約だけが使われます。</p> : <>
              <div className="space-y-2 pr-2">{draft.chunks.map((chunk, index) => <article key={index} className="border-t pt-2 text-xs"><div className="flex items-center justify-between gap-3"><b>{chunk.heading}</b><span className="text-gray-500">{chunk.sourceRef}</span></div><textarea aria-label={`AI回答に使用する詳細情報${index + 1}の編集`} className={`${inputClass} mt-1`} value={chunk.content} onChange={(event) => updateImportDraft(item.id, { chunks: draft.chunks.map((entry, i) => i === index ? { ...entry, content: event.target.value } : entry) })} /><button type="button" className="mt-1 rounded border px-2 py-1 text-xs" onClick={() => updateImportDraft(item.id, { chunks: draft.chunks.filter((_entry, i) => i !== index) })}>この詳細情報を除外</button></article>)}</div>
              <label className="flex items-start gap-2 border-t pt-3 text-sm"><input type="checkbox" checked={draft.detailsReviewed} onChange={(event) => updateImportDraft(item.id, { detailsReviewed: event.target.checked })} />安全な詳細情報を個別に確認しました（確認記録を残す）</label>
            </>}
          </section>
          </details>
          <p className="text-xs text-gray-500">検出した表の行数は回答数・回答者数とは区別されます。調査数値と回答者母数は資料で確認してください。原本ファイルは永続保存しません。登録後は管理者確認済みの要約・AIが回答に使用する詳細情報のみが会社ナレッジDBに保存されます。検索期限は登録日から1年です。</p>
          <div className="sticky bottom-0 border-t bg-white py-3"><p className="mb-2 text-xs text-gray-700">このボタンで管理者承認として記録されます。安全性を判定できない詳細は保留します。{draft.surveyMetrics ? ` 回答数は${draft.responseCount ?? '未確認'}（表のデータ行数${draft.surveyMetrics.dataRowCount}とは別に確認）です。` : ''}</p><div className="flex flex-wrap justify-end gap-2"><button onClick={() => setActiveImportId(null)} className="rounded border px-4 py-2">キャンセル</button><button disabled={saving} onClick={() => void saveImport(item, true)} className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50">{saving ? '登録中…' : '登録する'}</button></div></div>
        </section></div>;
      })()}
    </section>
    <details className="rounded-lg border bg-white p-5"><summary className="cursor-pointer text-lg font-semibold">手入力で登録</summary><form onSubmit={submit} className="mt-4 space-y-4">
      <h2 className="text-lg font-semibold">情報を下書き登録</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1 text-sm">情報の種類<select className={inputClass} value={kind} onChange={(e) => { const nextKind = e.target.value as CompanyKnowledgeKind; setKind(nextKind); setManualAudienceRoles(defaultCompanyKnowledgeAudience(nextKind)); }}>
          <option value="official_policy">会社の正式方針</option><option value="evaluation_criteria">人事評価基準</option>
          <option value="survey_summary">社員アンケート集計</option><option value="organization_assessment_summary">組織アセスメント集計</option>
          <option value="internal_regulation">社内規程</option><option value="other_internal_material">その他の社内資料</option>
        </select></label>
        <label className="space-y-1 text-sm">名称<input className={inputClass} name="title" required maxLength={200} /></label>
        <label className="space-y-1 text-sm">適用開始日<input className={inputClass} name="effectiveFrom" type="date" defaultValue={today} required /></label>
        <label className="space-y-1 text-sm">適用終了日（任意）<input className={inputClass} name="effectiveUntil" type="date" /></label>
        <label className="space-y-1 text-sm">検索期限<input className={inputClass} name="expiresAt" type="date" defaultValue={dateInDays(365)} required /></label>
        <label className="space-y-1 text-sm">出所・文書名<input className={inputClass} name="sourceLabel" required maxLength={250} placeholder="人事制度規程 2026年版" /></label>
        <label className="space-y-1 text-sm md:col-span-2">承認済み要約<textarea className={inputClass} name="summary" rows={4} required maxLength={4000} /></label>
        <label className="space-y-1 text-sm">対象職種（任意、行・読点区切り）<textarea className={inputClass} name="targetJobTitles" rows={2} placeholder="営業部長" /></label>
        <label className="space-y-1 text-sm">対象等級（任意、行・読点区切り）<textarea className={inputClass} name="targetGrades" rows={2} placeholder="G3" /></label>
      </div>
      <label className="block max-w-xl space-y-1 text-sm">AI回答に利用できる社員の範囲<select className={inputClass} value={manualAudienceRoles.includes('member') ? 'all' : manualAudienceRoles.includes('manager') ? 'manager' : 'admin'} onChange={(event) => setManualAudienceRoles((event.target.value === 'all' ? ['admin', 'manager', 'member'] : event.target.value === 'manager' ? ['admin', 'manager'] : ['admin']) as ImportDraft['audienceRoles'])}><option value="all">全社員</option><option value="manager">管理職以上</option><option value="admin">管理者のみ</option></select>
        <span className="text-xs text-gray-500">正式方針・評価基準・社員アンケートは全社員が初期値です。管理者のみ・管理職以上は管理者が選んだ場合だけ適用します。職種・等級は閲覧制限に使いません。</span>
      </label>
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
      </section>}
      {kind === 'evaluation_criteria' && <p className="text-sm text-amber-800">個人別の評価結果や給与情報は登録できません。対象職種・等級は任意で、社員の閲覧制限には使いません。</p>}
      <button disabled={saving} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? '登録中…' : '下書きを登録'}</button>
    </form></details>
    <details className="rounded-lg border bg-white p-5"><summary className="cursor-pointer text-lg font-semibold">職種・等級の管理（その他の社内資料のみ）</summary><section className="mt-4 space-y-3">
      <p className="text-sm text-gray-600">登録済みの正式方針・評価基準・アンケート集計の閲覧制限には、職種・等級を使いません。その他の社内資料で対象を限定する場合だけ、ここで社内確認済みの情報を登録してください。質問時の職種整理の参考には使えますが、未確認情報から本人に適用する基準を断定しません。</p>
      {members.map((member, index) => <form key={member.userId} onSubmit={(event) => void verifyTarget(event, member)} className="grid gap-3 border-t pt-3 md:grid-cols-[minmax(0,1fr)_1fr_1fr_auto] md:items-end">
        <div className="text-xs"><div className="font-medium">対象者 {index + 1}</div><div className="text-gray-500">{roleLabel[member.role] ?? '会社メンバー'} · {member.knowledge_target_verified_at ? '確認済み' : '未確認'}</div></div>
        <label className="space-y-1 text-xs">確認した職種<input className={inputClass} name="jobTitle" defaultValue={member.job_title ?? ''} maxLength={100} /></label>
        <label className="space-y-1 text-xs">確認した等級<input className={inputClass} name="gradeLabel" defaultValue={member.grade_label ?? ''} maxLength={80} /></label>
        <div className="space-y-2"><label className="flex gap-1 text-xs"><input name="sourceConfirmed" type="checkbox" required />社内の確認済み情報を照合</label><button className="rounded border px-3 py-2 text-xs">対象を保存</button></div>
      </form>)}
      {members.length === 0 && !loading && <p className="text-sm text-gray-500">会社メンバーが見つかりません。</p>}
    </section></details>
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">登録済みの版</h2>
      {loading ? <p>読み込み中…</p> : items.length === 0 ? <p className="text-sm text-gray-500">登録はありません。</p> : items.map((item) => <article key={item.id} className="space-y-2 rounded-lg border bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{item.title}（第{item.version_no}版）</h3><p className="text-xs text-gray-600">{kindLabel[item.kind]} · {item.source_label} · {item.effective_from}〜{item.effective_until ?? '終了日なし'} · 期限 {new Date(item.expires_at).toLocaleDateString()}</p><p className="text-xs text-gray-600">利用対象: {item.audience_roles.map((role) => roleLabel[role] ?? role).join('、')} · 詳細情報: {(item.knowledge_chunks ?? []).filter((chunk) => chunk.reviewed).length}/{(item.knowledge_chunks ?? []).length}件を確認</p></div><span className="rounded bg-gray-100 px-2 py-1 text-xs">{statusLabel[item.approval_status]}</span></div>
        <p className="whitespace-pre-wrap text-sm">{item.summary}</p>
        {(item.kind === 'survey_summary' || item.kind === 'organization_assessment_summary') && <p className="text-xs text-gray-600">調査: {item.survey_name} · {item.survey_period_from}〜{item.survey_period_until ?? ''} · {item.response_count}/{item.population_count}件 · 利用範囲: {item.usage_scope}</p>}
        {(item.survey_metrics?.metrics.numericQuestions.length ?? 0) > 0 && <section aria-label="設問別尺度集計" className="space-y-2 rounded border bg-slate-50 p-3">{item.survey_metrics!.metrics.numericQuestions.map((metric, index) => <pre key={`${item.id}-metric-${index}`} className="whitespace-pre-wrap text-xs">{formatSurveyNumericQuestion(metric)}</pre>)}</section>}
        <div className="flex flex-wrap gap-2">{item.approval_status === 'draft' && <><button onClick={() => openStoredDraft(item)} className="rounded border px-3 py-1 text-sm">下書きと詳細情報を確認・編集</button><button disabled={(item.knowledge_chunks ?? []).some((chunk) => !chunk.reviewed)} onClick={() => void act(item, 'approve')} className="rounded border px-3 py-1 text-sm disabled:opacity-40">承認</button></>}{item.approval_status === 'approved' && <button onClick={() => void act(item, 'revoke')} className="rounded border px-3 py-1 text-sm">承認取消</button>}<button onClick={() => void act(item, 'delete')} className="rounded border border-red-300 px-3 py-1 text-sm text-red-700">削除</button></div>
      </article>)}
    </section>
  </main></AdminGuard>;
}
