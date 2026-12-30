'use client';

import ManagementAttachments from '@/components/ui/ManagementAttachments';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStrategyStore } from '@/store/strategyStore';
import type { FinancePLRow } from '@/types/strategy';
import { openCeoChatRequest, updateCeoChatMessages, useCeoChatStore } from '@/store/ceoChatStore';
import { supabase } from '@/utils/supabase/client';
import { getIndustryLabel } from '@/utils/industryTemplates';
import { useAutofillStore, type AutofillCandidate, type PendingAutofill } from '@/lib/autofill/autofillStore';
import { combineFinance, splitFinanceWrite, summaryFollowsPL } from '@/lib/autofill/financeWrite';
import { PL_KEYS } from '@/lib/autofill/filingCandidates';
import { approvedEvidence } from '@/lib/autofill/approvedEvidence';
import { applyPolicy, enrichSegments, hasPolicyChanges, policyLabels } from '@/lib/autofill/management';
import { collectManagement } from '@/lib/autofill/intakeClient';
import { type IdentifyCandidate, type PipelineProgress } from '@/lib/autofill/client';
import { normalizeCompanyName } from '@/lib/autofill/edinetIdentify';
import { buildApplyReport, formatApplyReportText, FINANCE_SHORT_LABEL, summarizeAcquisition, type ApplyReport } from '@/lib/autofill/applyReport';
import {
  BS_FINANCE_KEYS,
  FINANCE_KEYS,
  SEGMENT_BS_KEYS,
  type SegmentBSKey,
  PROFILE_KEYS,
  PROFILE_LABEL,
  planFilingApply,
  canApplyFinanceCell,
  financeTableOf,
  hasFinanceValue,
  profileCandidateValue,
  type ApplicableCandidate,
  type CurrentFilingProfile,
  type FinanceKey,
  type ProfileKey,
} from '@/lib/autofill/filingCandidates';
import type { PublicCandidate } from '@/lib/autofill/publicCandidate';
import { applyCandidateEdits, editsAreValid, EDITABLE_KEYS, type CandidateEdits, type EditableKey } from '@/lib/autofill/candidateEdits';

const isEditableKey = (k: ProfileKey): k is EditableKey => (EDITABLE_KEYS as readonly string[]).includes(k);
import type { SourceRef } from '@/lib/autofill/companyCandidates';

const ERROR_TEXT: Record<string, string> = {
  autofill_disabled: 'この機能は停止されています',
  unauthorized: 'ログインが必要です',
  forbidden: 'この会社の入力を行う権限がありません',
  insufficient_role: '管理者または管理職のみ実行できます',
  strategy_mismatch: '戦略と企業が一致しません。画面を再読み込みしてください',
  edinet_not_configured: '公開資料の取得が設定されていません（管理者に確認してください）',
  edinet_unavailable: '公開資料の取得に失敗しました。時間をおいて再度お試しください',
  codelist_unavailable: 'EDINETコードリストを取得できませんでした。時間をおいて再度お試しください',
  invalid_payload: '会社名または証券コード（4桁）を入力してください',
};

const DISPLAY_TEXT_MAX = 60;
const SEGMENT_BS_LABEL: Record<SegmentBSKey, string> = {
  totalAssets: '総資産', investedCapital: '投下資本',
  ar: '売掛金',
  inventory: '棚卸資産',
  ap: '買掛金',
  fixedAssets: '固定資産',
  interestBearingDebt: '有利子負債',
  equity: '株主資本',
};
/** 候補の金額は円のまま、桁区切りで表示する（丸めると原本と照合できないため） */
const yenText = (v: number | undefined) => (v === undefined ? '未取得' : `${v.toLocaleString('ja-JP')}円`);

type RowStatus = 'empty' | 'same' | 'differs' | 'none';
type SegmentPLCell = { value: number; registered?: number; status: RowStatus };

const isPublic = (c: AutofillCandidate): c is PublicCandidate => 'origin' in c;

function targetLabel(c: AutofillCandidate): string {
  if (!isPublic(c)) return `${c.filer.name}（証券コード ${c.filer.secCode ?? '未確認'}・${c.docTypeCode === '130' ? '訂正有価証券報告書' : '有価証券報告書'} ${c.docId}）`;
  if (c.origin === 'WEB') return `${c.filer.name}（公開情報・出典${c.sources.length}件）`;
  return `取り込んだ資料（${c.sources.map((s) => (s.source === 'DOCUMENT' ? s.fileName : '')).filter(Boolean).join('、') || '資料名未確認'}）`;
}

function Source({ source: s }: { source: SourceRef }) {
  if (s.source === 'WEB') return (
    <>
      <a href={/^https?:\/\//i.test(s.url) ? s.url : undefined} target="_blank" rel="noreferrer" className="text-blue-800 underline">{s.title}</a>
      {' ・'}{s.confirmedOn} {s.contentKind === '原文' ? '・公式サイト' : '・AI要約'}
    </>
  );
  if (s.source === 'DOCUMENT') return <>資料：{s.fileName}</>;
  return <>EDINET {s.docId}</>;
}

function candidateRaw(k: ProfileKey, c: ApplicableCandidate): string {
  const value = profileCandidateValue(c, k);
  return value === undefined ? '' : String(value);
}

function currentRaw(k: ProfileKey, c: CurrentFilingProfile): string {
  if (k === 'isListed') return c.isListed === true ? 'true' : '';
  const v = c[k];
  return typeof v === 'string' ? v : '';
}

function displayRaw(k: ProfileKey, raw: string): string {
  if (!raw) return '';
  if (k === 'fiscalYearEnd') return `${raw}月`;
  if (k === 'isListed') return raw === 'true' ? '上場' : '非上場';
  if (k === 'employees') return `${raw}名`;
  if (k === 'industry') return getIndustryLabel(raw, { full: true });
  if (k === 'businessContent' && Array.from(raw).length > DISPLAY_TEXT_MAX) return `${Array.from(raw).slice(0, DISPLAY_TEXT_MAX).join('')}…`;
  return raw;
}

function sameRaw(k: ProfileKey, a: string, b: string): boolean {
  if (k === 'companyName') return normalizeCompanyName(a) === normalizeCompanyName(b);
  return a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

function profileStatus(k: ProfileKey, cand: string, cur: string): RowStatus {
  if (!cand) return 'none';
  if (!cur) return 'empty';
  return sameRaw(k, cand, cur) ? 'same' : 'differs';
}

type ExistingYearRow = { year: number };

function existingFinance(year: number, k: FinanceKey, pl: ReadonlyArray<ExistingYearRow>, bs: ReadonlyArray<ExistingYearRow>): number | undefined {
  const table = BS_FINANCE_KEYS.includes(k) ? bs : pl;
  const row = table.find((r) => r.year === year) as unknown as Record<string, unknown> | undefined;
  const v = row?.[k];
  return hasFinanceValue(v) ? v : undefined;
}

type FinanceCell = { value: number; status: RowStatus; registered?: number };
type FinanceYearView = { year: number; cells: Partial<Record<FinanceKey, FinanceCell>>; hasEmpty: boolean; hasDiffers: boolean };

function financeYearViews(c: ApplicableCandidate, pl: ReadonlyArray<ExistingYearRow>, bs: ReadonlyArray<ExistingYearRow>): FinanceYearView[] {
  return c.finance.flatMap((y) => {
    const cells: Partial<Record<FinanceKey, FinanceCell>> = {};
    let hasEmpty = false;
    let hasDiffers = false;
    for (const k of FINANCE_KEYS) {
      const cand = y[k];
      if (!cand || !canApplyFinanceCell(c, financeTableOf(k), null, y.year, k)) continue;
      const registered = existingFinance(y.year, k, pl, bs);
      const status: RowStatus = registered === undefined ? 'empty' : registered === cand.value ? 'same' : 'differs';
      if (status === 'empty') hasEmpty = true;
      if (status === 'differs') hasDiffers = true;
      cells[k] = { value: cand.value, status, registered };
    }
    return Object.keys(cells).length ? [{ year: y.year, cells, hasEmpty, hasDiffers }] : [];
  });
}

function saveFailureCause(reason: string, code?: string): string {
  if (code === 'REVISION_CONFLICT') return '他の利用者が同時に更新したため';
  if (reason === 'pending_queued') return '別の保存が進行中のため';
  return '保存処理が完了しなかったため';
}

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** 登録中の企業と取得対象の企業が違うか（取り違え防止）。登録中の情報が空なら違いとはしない */
export function differsFromRegistered(registeredName: string, registeredTicker: string, candidate: Pick<ApplicableCandidate, 'filer'>): boolean {
  const nameDiffers = registeredName.trim() !== '' && candidate.filer.name.trim() !== '' &&
    normalizeCompanyName(registeredName) !== normalizeCompanyName(candidate.filer.name);
  const tickerDiffers = registeredTicker.trim() !== '' && candidate.filer.secCode !== null && registeredTicker.trim() !== candidate.filer.secCode;
  return nameDiffers || tickerDiffers;
}

export default function CompanyAutofillPanel({ disabled,allowPolicy=false }: { disabled?: boolean;allowPolicy?:boolean }) {
  const companyId = useStrategyStore((s) => s.companyId ?? null);
  const strategyId = useStrategyStore((s) => s.strategyId ?? null);
  const storedName = useStrategyStore((s) => s.companyName ?? '');
  const storedTicker = useStrategyStore((s) => s.ticker ?? '');
  const storedFiscalEnd = useStrategyStore((s) => s.fiscalYearEnd ?? '');
  const storedListed = useStrategyStore((s) => s.isListed);
  const storedLocation = useStrategyStore((s) => s.location ?? '');
  const storedEmployees = useStrategyStore((s) => s.employees ?? '');
  const storedBusiness = useStrategyStore((s) => s.businessContent ?? '');
  const storedIndustry = useStrategyStore((s) => s.industry ?? '');
  const storedSegments = useStrategyStore((s) => s.businessSegments ?? []);
  const storedSegmentPL = useStrategyStore((s) => s.segmentPL ?? {});
  const storedSegmentBS = useStrategyStore((s) => (s as unknown as { segmentBS?: Record<string, Array<{ year: number } & Record<string, unknown>>> }).segmentBS ?? {});
  const financePL = useStrategyStore((s) => s.financePL ?? []);
  const financeBS = useStrategyStore((s) => s.financeBS ?? []);
  const pending = useAutofillStore((s) => s.pending);
  const setPending = useAutofillStore((s) => s.setPending);

  const current = useMemo<CurrentFilingProfile>(
    () => ({
      companyName: storedName,
      ticker: storedTicker,
      fiscalYearEnd: String(storedFiscalEnd),
      isListed: storedListed,
      location: storedLocation,
      employees: String(storedEmployees ?? ''),
      businessContent: storedBusiness,
      industry: storedIndustry,
    }),
    [storedName, storedTicker, storedFiscalEnd, storedListed, storedLocation, storedEmployees, storedBusiness, storedIndustry],
  );

  const [text, setText] = useState(storedName);
  const [officialUrl,setUrl]=useState('');
  const [files,setFiles]=useState<File[]>([]);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>{
    setText(storedName);setFiles([]);setUrl('');setView(null);setDone(null);setError(null);setNotice(null);setBusy(false);setAmbiguous(null);
    return ()=>controller.current?.abort();
  },[companyId,strategyId]);
  useEffect(()=>{if(storedName) setText(storedName);},[storedName]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<PipelineProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState<IdentifyCandidate[] | null>(null);
  const [view, setView] = useState<PendingAutofill | null>(null);
  const [missingPeriods, setMissingPeriods] = useState<string[]>([]);
  const [overProfile, setOverProfile] = useState<ProfileKey[]>([]);
  const [overYears, setOverYears] = useState<number[]>([]);
  const [otherCompanyOk, setOtherCompanyOk] = useState(false);
  const [done, setDone] = useState<ApplyReport | null>(null);
  const [edits, setEdits] = useState<CandidateEdits>({});
  const [reviewedCells, setReviewedCells] = useState<string[]>([]);

  useEffect(() => {
    if (!pending) return;
    if (pending.companyId !== companyId || pending.strategyId !== strategyId) return;
    setView(pending);
    setMissingPeriods([]);
    setNotice(null);
    setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, companyId, strategyId]);

  useEffect(() => {
    setOverProfile([]);
    setOverYears([]);
    setOtherCompanyOk(false);
    setEdits({});
    setReviewedCells([]);
  }, [view]);

  const candidate = useMemo(() => {
    if (!view || view.companyId !== companyId || view.strategyId !== strategyId) return null;
    const next = applyCandidateEdits(view.candidate, edits);
    if (reviewedCells.length) {
      next.evidence = Object.fromEntries(Object.entries(next.evidence ?? {}).map(([key, item]) =>
        [key, item.reviewable && reviewedCells.includes(key) ? { ...item, reviewedByUser: true } : item]));
    }
    return next;
  }, [view, edits, reviewedCells, companyId, strategyId]);
  const policyChanges = useStrategyStore((state) => allowPolicy && hasPolicyChanges(state, candidate?.policy));

  const selection = useMemo(() => {
    if (!candidate) return null;
    const profile = PROFILE_KEYS.map((k) => {
      const cand = candidateRaw(k, candidate);
      const cur = currentRaw(k, current);
      return { key: k, cand, cur, status: profileStatus(k, cand, cur) };
    });
    const years = financeYearViews(candidate, financePL, financeBS);
    const hasSegmentNames = candidate.segments?.items.some((i) => i.name?.trim() && !i.requiresSourceReview);
    const segNew = Boolean(hasSegmentNames && storedSegments.length === 0);
    const segKept = Boolean(hasSegmentNames && storedSegments.length > 0);
    const profileTargets = profile.filter((r) => r.status === 'empty' || r.status === 'differs').map((r) => r.key);
    const yearTargets = years.filter((y) => y.hasEmpty || y.hasDiffers).map((y) => y.year);
    const candidateSegNames = (candidate.segments?.items ?? []).flatMap((i) => (i.name?.trim() && !i.requiresSourceReview ? [i.name] : []));
    const segPlNames = segNew ? candidateSegNames : candidateSegNames.filter((n) => storedSegments.some((s) => s.name === n));
    const segPl = segPlNames.flatMap((name) => {
      const item = candidate.segments?.items.find((i) => i.name === name);
      return (item?.byYear ?? []).flatMap((y) => {
        const row = (storedSegmentPL[name] ?? []).find((r) => r.year === y.year);
        const cell = (value: number | undefined, registered: number | undefined): SegmentPLCell | undefined =>
          !hasFinanceValue(value) ? undefined : { value, registered, status: registered === undefined ? 'empty' : registered === value ? 'same' : 'differs' };
        const cells = PL_KEYS.map((k) => canApplyFinanceCell(candidate, 'segmentPL', name, y.year, k)
          ? cell(k === 'revenue' ? y.sales : y[k], hasFinanceValue(row?.[k]) ? row[k] : undefined) : undefined);
        return cells.some(Boolean) ? [{ name, year: y.year, cells }] : [];
      });
    });
    const segPlHasEmpty = segPl.some((r) => r.cells.some((c) => c?.status === 'empty'));
    const segPlOverwrite = segPl.some((r) => r.cells.some((c) => c?.status === 'differs') && overYears.includes(r.year));
    const candidateBsNames = (candidate.segmentBS ?? []).map((s) => s.name);
    const segBsNames = segNew ? candidateBsNames.filter((n) => candidateSegNames.includes(n)) : candidateBsNames.filter((n) => storedSegments.some((s) => s.name === n));
    const segBs = segBsNames.flatMap((name) => {
      const item = candidate.segmentBS?.find((s) => s.name === name);
      return (item?.byYear ?? []).flatMap((y) => {
        const row = (storedSegmentBS[name] ?? []).find((r) => r.year === y.year);
        const cells: Partial<Record<SegmentBSKey, SegmentPLCell>> = {};
        for (const k of SEGMENT_BS_KEYS) {
          const value = y[k];
          if (!hasFinanceValue(value) || !canApplyFinanceCell(candidate, 'segmentBS', name, y.year, k)) continue;
          const registered = typeof row?.[k] === 'number' ? (row[k] as number) : undefined;
          cells[k] = { value, registered, status: registered === undefined ? 'empty' : registered === value ? 'same' : 'differs' };
        }
        return Object.keys(cells).length ? [{ name, year: y.year, cells }] : [];
      });
    });
    const allSegBsCells = segBs.flatMap((r) => Object.values(r.cells));
    const segBsHasEmpty = allSegBsCells.some((c) => c?.status === 'empty');
    const segBsOverwrite = segBs.some((r) => Object.values(r.cells).some((c) => c?.status === 'differs') && overYears.includes(r.year));
    const details=enrichSegments(storedSegments,candidate);
    const applyCount =
      (details.some((s,i)=>s!==storedSegments[i])?1:0)+
      (policyChanges ? 1 : 0) +
      profile.filter((r) => r.status === 'empty' || (r.status === 'differs' && overProfile.includes(r.key))).length +
      years.filter((y) => y.hasEmpty || (y.hasDiffers && overYears.includes(y.year))).length +
      (segNew ? 1 : 0) +
      (segPlHasEmpty || segPlOverwrite ? 1 : 0) +
      (segBsHasEmpty || segBsOverwrite ? 1 : 0);
    const hasDifferences = profile.some((r) => r.status === 'differs') || years.some((y) => y.hasDiffers) ||
      segPl.some((r) => r.cells.some((cell) => cell?.status === 'differs')) ||
      allSegBsCells.some((cell) => cell?.status === 'differs');
    return { profile, years, segNew, segKept, profileTargets, yearTargets, applyCount, hasDifferences, segPlNames, segPl, segBsNames, segBs };
  }, [candidate, policyChanges, current, financePL, financeBS, storedSegments, storedSegmentPL, storedSegmentBS, overProfile, overYears]);

  if (process.env.NEXT_PUBLIC_STAGE1_AUTOFILL_DISABLED === 'true') return null;

  const fetchCandidates = async () => {
    setError(null);
    setNotice(null);
    setDone(null);
    setAmbiguous(null);
    setView(null);
    if (!companyId || !strategyId) {
      setError('企業の情報を読み込んでから、もう一度お試しください');
      return;
    }
    if (!text.trim()) {
      setError('会社名または証券コード（4桁）を入力してください');
      return;
    }
    controller.current?.abort();
    const task=controller.current=new AbortController();
    const signal=task.signal;
    setBusy(true);
    setProgress({ step: 0, total: 1, label: '準備しています' });
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token ?? null;
      if (!token) throw new Error('unauthorized');
      if(signal.aborted)return;
      const result = await collectManagement({
        files,officialUrl:officialUrl.trim()||undefined,signal,
        text: text.trim(),
        companyId,
        strategyId,
        token,
        onProgress:p=>{if(!signal.aborted)setProgress(p);},
      });
      if(signal.aborted)return;
      if (result.status === 'FOUND') {
        setView({ companyId, strategyId, fetchedAt: result.fetchedAt, candidate: result.candidate, documentReview: result.documentReview });
        setMissingPeriods(result.missingPeriods);
        setNotice(null);
      } else if (result.status === 'AMBIGUOUS') {
        setAmbiguous(result.candidates);
      } else {
        setNotice(result.message);
      }
    } catch (e) {
      if(signal.aborted)return;
      const code = e instanceof Error ? e.message : '';
      setError(ERROR_TEXT[code] ?? '公開資料の取得に失敗しました。時間をおいて再度お試しください');
    } finally {
      if(controller.current===task){setBusy(false);setProgress(null);}
    }
  };

  const fromDocument = candidate !== null && isPublic(candidate) && candidate.origin === 'DOCUMENT';
  const mismatch = candidate ? differsFromRegistered(storedName, storedTicker, candidate) : false;
  const companyReview = mismatch || Boolean(candidate && isPublic(candidate) &&
    candidate.origin === 'DOCUMENT' && (candidate.requiresCompanyReview || !candidate.filer.name.trim()));
  const mismatchBlocked = companyReview && !otherCompanyOk;
  const nothingToApply = !selection?.applyCount;
  const approveDisabled = Boolean(disabled) || saving || mismatchBlocked || nothingToApply || !editsAreValid(edits);
  const acquisition = candidate ? summarizeAcquisition(candidate, missingPeriods) : null;

  function openDocumentReview() {
    if (!view?.documentReview) return;
    setMissingPeriods([]);
    setView({ ...view, candidate: view.documentReview, documentReview: undefined });
  }

  const cancelView = () => {
    setView(null);
    setNotice(null);
  };

  const approve = async () => {
    if (!view || !candidate || !selection || approveDisabled) return;
    const toApply = candidate;
    const before = useStrategyStore.getState();
    if ((before.companyId ?? null) !== view.companyId || (before.strategyId ?? null) !== view.strategyId) {
      setError('企業が切り替わったため、反映しません。候補を取得し直してください');
      setView(null);
      return;
    }
    if (before.dirty) {
      setError('ほかに未保存の変更があるため、反映しません。画面左下の「全体保存」で保存してから、もう一度お試しください。');
      return;
    }
    setSaving(true);
    setError(null);
    setDone(null);
    try {
      const now = useStrategyStore.getState();
      const st = now as unknown as { financePL: Array<Record<string, unknown> & { year: number }>; financeBS: Array<Record<string, unknown> & { year: number }> };
      const pl = st.financePL ?? [];
      const bs = st.financeBS ?? [];
      const plan = planFilingApply({
        current: {
          companyName: now.companyName ?? '',
          ticker: String(now.ticker ?? ''),
          fiscalYearEnd: String(now.fiscalYearEnd ?? ''),
          isListed: now.isListed,
          location: now.location ?? '',
          employees: String(now.employees ?? ''),
          businessContent: now.businessContent ?? '',
          industry: now.industry ?? '',
        },
        currentFinance: combineFinance(pl as never, bs as never),
        candidate: toApply,
        selectedProfile: selection.profileTargets,
        overwriteProfile: overProfile,
        selectedYears: selection.yearTargets,
        overwriteYears: overYears,
        selectedSegments: selection.segNew,
        overwriteSegments: false,
        currentSegmentCount: (now.businessSegments ?? []).length,
        currentSegmentPL: now.segmentPL as Record<string, Array<{ year: number } & Record<string, unknown>>>,
        segmentPlNames: selection.segPlNames,
        currentSegmentBS: (now as unknown as { segmentBS?: Record<string, Array<{ year: number } & Record<string, unknown>>> }).segmentBS ?? {},
        segmentBsNames: selection.segBsNames,
      });

      const profileWrite: Record<string, unknown> = { ...plan.profilePatch };
      if (plan.segmentsPatch) {
        profileWrite.businessSegments = plan.segmentsPatch.map((s) => ({
          id: crypto.randomUUID(),
          name: s.name,
          revenue: s.revenueMillion,
          profit: s.profitMillion,
        }));
      }
      const initial=(profileWrite.businessSegments as typeof storedSegments|undefined)??now.businessSegments??[];
      const enriched=enrichSegments(initial,toApply);
      if(enriched.some((v,i)=>v!==initial[i])) profileWrite.businessSegments=enriched;
      if (Object.keys(profileWrite).length > 0) now.setProfile(profileWrite as Parameters<typeof now.setProfile>[0]);
      const written = splitFinanceWrite(plan, pl as never, bs as never);
      if (written.pl) {
        now.setFinancePL(written.pl as never);
        const summary = summaryFollowsPL(now.financeSummary, pl, written.pl);
        if (summary) now.setFinanceSummary(summary as never);
      }
      if (written.bs) now.setFinanceBS(written.bs as never);
      if (plan.segmentPlPatch) {
        const merged: Record<string, FinancePLRow[]> = { ...(useStrategyStore.getState().segmentPL ?? {}) };
        for (const [name, rows] of Object.entries(plan.segmentPlPatch)) {
          const byYear = new Map<number, FinancePLRow>((merged[name] ?? []).map((r) => [r.year, r]));
          for (const r of rows) byYear.set(r.year, { ...byYear.get(r.year), ...r } as FinancePLRow);
          merged[name] = [...byYear.values()].sort((a, b) => a.year - b.year);
        }
        now.setSegmentPL(merged, Object.keys(plan.segmentPlPatch));
      }
      if (plan.segmentBsPatch) {
        const storeNow = useStrategyStore.getState() as unknown as { segmentBS?: Record<string, Array<{ year: number } & Record<string, unknown>>>; setSegmentBS: (d: Record<string, unknown[]>, names: string[]) => void };
        const mergedBs: Record<string, Array<{ year: number } & Record<string, unknown>>> = { ...(storeNow.segmentBS ?? {}) };
        for (const [name, rows] of Object.entries(plan.segmentBsPatch)) {
          const byYear = new Map<number, { year: number } & Record<string, unknown>>((mergedBs[name] ?? []).map((r) => [r.year, r]));
          for (const r of rows) byYear.set(r.year, { ...byYear.get(r.year), ...r });
          mergedBs[name] = [...byYear.values()].sort((a, b) => a.year - b.year);
        }
        storeNow.setSegmentBS(mergedBs, Object.keys(plan.segmentBsPatch));
      }

      now.recordIntakeSources?.(approvedEvidence(toApply,now,useStrategyStore.getState()));
      const policyApplied = allowPolicy && applyPolicy(now, toApply.policy);
      const res = await useStrategyStore.getState().saveStrategyData({ reason: 'stage1:autofill-approve' });
      if (useStrategyStore.getState().companyId!==view.companyId || useStrategyStore.getState().strategyId!==view.strategyId) return;
      if (!res.ok) {
        setView(null);
        setError(`反映した内容は入力欄に残っていますが、${saveFailureCause(res.reason, res.code)}保存できませんでした。画面左下の「全体保存」で保存してください。`);
        return;
      }

      const report = buildApplyReport({ plan, candidate: toApply, missingPeriods });
      if (enriched.some((item, index) => item !== initial[index])) report.applied.push('事業概要');
      if (policyApplied) report.applied.push('経営理念・MVV・経営方針など（STAGE2）');
      setDone(report);
      if (view.documentReview) openDocumentReview();
      else setView(null);
      const ticket = openCeoChatRequest(useCeoChatStore.getState().ownerKey);
      if (ticket) {
        const content = formatApplyReportText({ companyName: toApply.filer.name || '取り込んだ資料', report });
        updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
      }
    } catch {
      setError('反映・保存に失敗しました。画面を再読み込みして、状況を確認してください。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-zinc-200 bg-bluegray-mist p-2 text-sm">
      <div className="font-medium text-slate-800">経営情報を取得する</div>
      <p className="text-xs text-slate-600">公開情報やお手持ちの資料から、企業情報・財務データ・経営理念などを自動入力します。</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          会社名または証券コード
          <input aria-label="会社名・証券コード・相談文" className="ml-1 w-56 rounded border px-2 py-1" value={text} onChange={(e) => setText(e.target.value)} disabled={disabled || busy || saving} placeholder="例：トヨタ自動車 / 7203" />
        </label>
        <label className="text-xs">公式Webサイト（任意）
          <input type="url" value={officialUrl} disabled={disabled||busy||saving} className="ml-1 w-56 rounded border px-2 py-1" placeholder="https://…" onChange={e=>setUrl(e.target.value)}/>
        </label>
        <ManagementAttachments className="w-full max-w-sm" key={JSON.stringify([companyId, strategyId])}
          files={files} onChange={setFiles} disabled={disabled || busy || saving} />
        {busy && <button type="button" onClick={()=>controller.current?.abort()}>キャンセル</button>}
        <button type="button" className="rounded bg-accent-action px-3 py-2 text-white" onClick={fetchCandidates} disabled={disabled || busy || saving}>
          {busy ? '取得中…' : '経営情報を取得する'}
        </button>
      </div>

      {busy && progress ? (
        <div role="status" className="space-y-1 text-xs text-slate-700">
          <div>{progress.label}（{progress.step}/{progress.total}）</div>
          <div className="h-1.5 w-full overflow-hidden rounded bg-slate-200">
            <div className="h-full bg-accent-action transition-all" style={{ width: `${progress.total > 0 ? Math.round((progress.step / progress.total) * 100) : 0}%` }} />
          </div>
        </div>
      ) : null}

      {saving ? <div role="status" className="text-xs text-slate-700">反映して保存しています…</div> : null}
      {error ? <div role="alert" className="text-xs text-danger">{error}</div> : null}
      {notice ? <div className="text-xs text-slate-700">{notice}</div> : null}

      {ambiguous ? (
        <div className="rounded border bg-white p-2 text-xs">
          同じ名前の会社が複数あります。証券コード（4桁）を付けて、もう一度取得してください：
          <ul className="list-disc pl-5">
            {ambiguous.map((c) => (
              <li key={c.edinetCode}>{c.name}（証券コード {c.secCode ?? '未確認'}／所在地 {c.address}）</li>
            ))}
          </ul>
        </div>
      ) : null}

      {candidate && view && selection && acquisition ? (
        <div className="space-y-2 rounded border bg-white p-2 text-xs">
          <h3 className="text-sm font-semibold text-slate-800">経営情報の取得が完了しました</h3>
          <dl className="grid gap-x-5 gap-y-1 sm:grid-cols-2">
            {acquisition.categories.map(({ label, status, detail }) => (
              <div key={label} className="flex items-baseline justify-between gap-2 rounded bg-slate-50 px-2 py-1">
                <dt>{label}</dt>
                <dd className={status === '取得済み' ? 'font-medium text-success' : 'text-slate-600'}>
                  {status}{detail && `（${detail}）`}
                </dd>
              </div>
            ))}
          </dl>
          {acquisition.hasHeldItems && (
            <p className="text-caution">要確認の項目は反映を保留します。対象は取得結果の詳細で確認できます。</p>
          )}
          {view.documentReview && (
            <p className="text-caution">
              確認が必要な添付資料があります。
              {nothingToApply ? (
                <button type="button" className="ml-2 text-blue-800 underline" onClick={openDocumentReview}>資料の候補を確認する</button>
              ) : '反映・保存後に資料の候補を確認できます。'}
            </p>
          )}
          {companyReview && (
            <label className="flex items-start gap-2 rounded border border-caution/40 bg-caution-soft p-2 text-caution">
              <input type="checkbox" className="mt-0.5" checked={otherCompanyOk} onChange={(e) => setOtherCompanyOk(e.target.checked)} disabled={disabled || saving} />
              {fromDocument
                ? `${mismatch ? `資料の会社名は「${candidate.filer.name}」です。 ` : ''}添付資料が対象企業（${storedName || candidate.filer.name || text}）の資料であることを確認しました。`
                : `取得対象（${candidate.filer.name}）と登録中の企業（${storedName}）の違いを確認しました。`}
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded bg-accent-action px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              onClick={approve}
              disabled={approveDisabled}
            >
              反映して保存する
            </button>
            <button type="button" className="rounded border px-3 py-1.5 text-xs" onClick={cancelView} disabled={saving}>
              取り消す
            </button>
            {nothingToApply && !mismatchBlocked && (
              <span className="text-slate-600">
                {selection.hasDifferences ? '上書きする項目は「取得結果の詳細」で選べます' : '反映できる新しい項目はありません'}
              </span>
            )}
          </div>
          <details key={view.fetchedAt + (companyReview ? '-company-review' : '')}>
            <summary className="cursor-pointer font-medium">取得結果の詳細</summary>
            <div className="mt-2 space-y-2">
              <div>取得対象：<span className="font-medium">{targetLabel(candidate)}</span></div>
              <p className="text-slate-600">未入力の項目と、上書きを選んだ項目を反映します。</p>
              {candidate.segments?.items.map((i) => (
                <p key={i.memberCode}>
                  {i.requiresSourceReview ? '【保留】' : ''}{i.proposed ? '【AI区分案】' : ''}{i.name}
                  {' '}{i.summaryKind ? '【AI要約】' : ''}{i.summary}
                  {' '}{[...i.mainProductsServices ?? [], ...i.keyCustomers ?? []].join('・')} {i.expansionScope}
                </p>
              ))}
              {candidate.policy && !!(candidate.policy.entries.length + candidate.policy.targets.length) && (
                <div className="space-y-1 rounded bg-slate-50 p-2">
                  <strong>STAGE2 {allowPolicy ? '未入力欄に反映' : '反映は管理者のみ'}</strong>
                  {candidate.policy.entries.map((e) => <p key={e.key}>{policyLabels[e.key]}【{e.kind}】{e.text} <small>{e.source} {e.basis}</small></p>)}
                  {candidate.policy.targets.map((t) => <p key={t.dueYear + t.label}>{t.dueYear}年 {t.scope}{t.label}目標 {t.base}{t.unit} {t.source}</p>)}
                </div>
              )}
              {acquisition.financeReview.length > 0 && (
                <ul className="list-disc pl-5 text-caution">
                  {acquisition.financeReview.map((item) => <li key={item}>{item}</li>)}
                </ul>
              )}
              {candidate.evidence && Object.keys(candidate.evidence).length > 0 && (
                <details>
                  <summary className="cursor-pointer">原資料の金額と取得元</summary>
                  {Object.entries(candidate.evidence).map(([k, v]) => {
                    const [, name, year, field] = JSON.parse(k) as [string, string | null, number, FinanceKey];
                    const caption = `${name ? name + ' ' : ''}${year}年度 ${FINANCE_SHORT_LABEL[field]}`;
                    const held = (v.requiresSourceReview && !v.reviewedByUser) || !v.unit;
                    const scope = v.consolidation === 'CONSOLIDATED' ? '連結'
                      : v.consolidation === 'NON_CONSOLIDATED' ? '単体' : '連結区分未確認';
                    return (
                      <div key={k} className="py-1">
                        <p>{caption} {v.raw.toLocaleString('ja-JP')}{v.unit ?? '（単位未確認）'} {scope} {v.ref} {held ? '【保留】' : ''}</p>
                        {v.reviewable && (
                          <label className="flex items-center gap-1">
                            <input type="checkbox" checked={reviewedCells.includes(k)} disabled={disabled || saving || mismatchBlocked}
                              aria-label={`${caption}の原資料を確認済み`}
                              onChange={() => setReviewedCells((list) => toggle(list, k))} />
                            この項目の年度・単位・符号を原資料で確認しました
                          </label>
                        )}
                      </div>
                    );
                  })}
                </details>
              )}

              <div className="font-medium">企業情報</div>
              <table className="w-full">
                <tbody>
                  {selection.profile.map((r) => (
                    <tr key={r.key} className="border-t align-top">
                      <th className="w-20 whitespace-nowrap py-1 pr-2 text-left font-medium text-slate-600">{PROFILE_LABEL[r.key]}</th>
                      <td className="break-all py-1 pr-2">
                        {isEditableKey(r.key) && (r.cand !== '' || edits[r.key] !== undefined) ? (
                          <input
                            aria-label={`編集（${PROFILE_LABEL[r.key]}）`}
                            className="w-full rounded border px-1 py-0.5"
                            value={edits[r.key] ?? r.cand}
                            onChange={(e) => setEdits((prev) => ({ ...prev, [r.key as EditableKey]: e.target.value }))}
                            disabled={disabled || saving}
                          />
                        ) : (
                          displayRaw(r.key, r.cand) || <span className="text-slate-400">取得できず</span>
                        )}
                        {r.key === 'employees' && edits.employees !== undefined && !editsAreValid(edits) ? (
                          <div className="text-danger">従業員数は1以上の数字で入力してください</div>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-1 text-right">
                        {r.status === 'none' ? <span className="text-slate-400">―</span> : null}
                        {r.status === 'empty' ? '未入力 → 反映' : null}
                        {r.status === 'same' ? <span className="text-slate-500">登録済みと同じ</span> : null}
                        {r.status === 'differs' ? (
                          <div className="space-y-0.5">
                            <div className="text-bluegray-deep">登録中：{displayRaw(r.key, r.cur)}</div>
                            <label className="flex items-center justify-end gap-1 text-bluegray-deep">
                              <input
                                type="checkbox"
                                aria-label={`上書き（${PROFILE_LABEL[r.key]}）`}
                                checked={overProfile.includes(r.key)}
                                onChange={() => setOverProfile((l) => toggle(l, r.key))}
                                disabled={disabled || saving || mismatchBlocked}
                              />
                              上書き
                            </label>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {selection.years.length > 0 ? (
                <>
                  <div className="font-medium">財務（直近5期・円）</div>
                  <div className="overflow-x-auto">
                    <table className="w-full whitespace-nowrap">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="py-1 pr-3 font-normal">年度</th>
                          {FINANCE_KEYS.map((k) => (
                            <th key={k} className="py-1 pr-3 text-right font-normal" title={k === 'netIncome' ? '親会社株主に帰属する当期純利益' : undefined}>
                              {FINANCE_SHORT_LABEL[k]}
                            </th>
                          ))}
                          <th className="w-px py-1 pl-2 text-left font-normal">扱い</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selection.years.map((y) => (
                          <tr key={y.year} className="border-t align-top">
                            <td className="py-1 pr-3 font-medium">{y.year}年度</td>
                            {FINANCE_KEYS.map((k) => {
                              const cell = y.cells[k];
                              return (
                                <td key={k} className="py-1 pr-3 text-right tabular-nums">
                                  {cell ? (
                                    <>
                                      {yenText(cell.value)}
                                      {cell.status === 'differs' ? <div className="text-bluegray-deep">登録中 {yenText(cell.registered)}</div> : null}
                                    </>
                                  ) : (
                                    <span className="text-slate-400">未取得</span>
                                  )}
                                </td>
                              );
                            })}
                            <td className="w-px py-1 pl-2">
                              {y.hasDiffers ? (
                                <label className="flex items-center gap-1 text-bluegray-deep">
                                  <input
                                    type="checkbox"
                                    aria-label={`上書き（${y.year}年度）`}
                                    checked={overYears.includes(y.year)}
                                    onChange={() => setOverYears((l) => toggle(l, y.year))}
                                    disabled={disabled || saving || mismatchBlocked}
                                  />
                                  上書き{y.hasEmpty ? '（未入力分は反映）' : ''}
                                </label>
                              ) : y.hasEmpty ? (
                                '未入力 → 反映'
                              ) : (
                                <span className="text-slate-500">登録済みと同じ</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}

              {[...new Set([
                ...selection.segPl.filter((r) => r.cells.some((c) => c?.status === 'differs')).map((r) => r.year),
                ...selection.segBs.filter((r) => Object.values(r.cells).some((c) => c?.status === 'differs')).map((r) => r.year),
              ])].filter((year) => !selection.years.some((y) => y.year === year && y.hasDiffers)).map((year) => (
                <label key={year} className="flex items-center gap-1 text-bluegray-deep">
                  <input type="checkbox" checked={overYears.includes(year)} aria-label={`上書き（${year}年度）`}
                    onChange={() => setOverYears((list) => toggle(list, year))} disabled={disabled || saving || mismatchBlocked} />
                  事業別財務の上書き（{year}年度）
                </label>
              ))}
              {selection.segPl.length > 0 ? (
                <>
                  <div className="font-medium">事業別PL（直近5期・円）</div>
                  <div className="overflow-x-auto">
                    <table className="w-full whitespace-nowrap">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="py-1 pr-3 font-normal">事業</th>
                          <th className="py-1 pr-3 font-normal">年度</th>
                          {PL_KEYS.map(k=><th key={k} className="py-1 pr-3 text-right font-normal">{FINANCE_SHORT_LABEL[k]}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {selection.segPl.map((r) => (
                          <tr key={`${r.name}-${r.year}`} className="border-t align-top">
                            <td className="py-1 pr-3 font-medium">{r.name}</td>
                            <td className="py-1 pr-3">{r.year}年度</td>
                            {r.cells.map((c, i) => (
                              <td key={i} className="py-1 pr-3 text-right tabular-nums">
                                {c ? yenText(c.value) : <span className="text-slate-400">未取得</span>}
                                {c?.status === 'differs' ? <div className="text-bluegray-deep">登録中 {yenText(c.registered)}</div> : null}
                                {c?.status === 'same' ? <div className="text-slate-500">登録済みと同じ</div> : null}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
              {selection.segBs.length > 0 ? (
                <>
                  <div className="font-medium">事業部別BS（円）</div>
                  <div className="overflow-x-auto">
                    <table className="w-full whitespace-nowrap">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="py-1 pr-3 font-normal">事業</th>
                          <th className="py-1 pr-3 font-normal">年度</th>
                          {SEGMENT_BS_KEYS.map((k) => (
                            <th key={k} className="py-1 pr-3 text-right font-normal">
                              {SEGMENT_BS_LABEL[k]}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {selection.segBs.map((r) => (
                          <tr key={`${r.name}-${r.year}`} className="border-t align-top">
                            <td className="py-1 pr-3 font-medium">{r.name}</td>
                            <td className="py-1 pr-3">{r.year}年度</td>
                            {SEGMENT_BS_KEYS.map((k) => {
                              const c = r.cells[k];
                              return (
                                <td key={k} className="py-1 pr-3 text-right tabular-nums">
                                  {c ? yenText(c.value) : <span className="text-slate-400">未取得</span>}
                                  {c?.status === 'differs' ? <div className="text-bluegray-deep">登録中 {yenText(c.registered)}</div> : null}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
              {selection.segNew && candidate.segments ? (
                <>
                  <div className="font-medium">事業セグメント（直近期・円）</div>
                  <ul className="space-y-0.5">
                    {candidate.segments.items
                      .filter((s) => s.name && !s.requiresSourceReview)
                      .map((s) => (
                        <li key={s.memberCode} className="flex flex-wrap gap-x-3">
                          <span className="font-medium">{s.name}</span>
                          <span className="whitespace-nowrap">売上高 {yenText(!s.byYear?.length || canApplyFinanceCell(candidate, 'segmentPL', s.name, s.byYear.at(-1)!.year, 'revenue') ? s.sales : undefined)}</span>
                          <span className="whitespace-nowrap">営業利益 {yenText(!s.byYear?.length || canApplyFinanceCell(candidate, 'segmentPL', s.name, s.byYear.at(-1)!.year, 'operatingIncome') ? s.operatingIncome : undefined)}</span>
                        </li>
                      ))}
                  </ul>
                </>
              ) : selection.segKept ? (
                <div className="space-y-0.5 text-slate-500">
                  <div>事業セグメント：登録済みのため変更しません</div>
                  {selection.segPlNames.length === 0 ? (
                    <div>資料の事業名（{candidate.segments?.items.map((i) => i.name).filter(Boolean).join('、')}）が登録中の事業名と一致しないため、事業別PLは反映しません</div>
                  ) : null}
                </div>
              ) : null}

              <details className="text-[11px] text-slate-600">
                <summary className="cursor-pointer">出典・注意（{candidate.issues.length}件）</summary>
                <div className="mt-1">
                  {candidate.sources?.length ? (
                    <>
                      <div>取得元（金額は円で表示）：</div>
                      <ul className="list-disc pl-5">
                        {candidate.sources.map((s) => (
                          <li key={s.source === 'WEB' ? s.url : s.source === 'DOCUMENT' ? s.fileName : s.docId}><Source source={s} /></li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <>
                      {!isPublic(candidate) && <>取得元：{candidate.filer.name}（EDINET {candidate.filer.edinetCode}）・書類 {candidate.docId}・期末 {candidate.periodEnd ?? '未確認'}・金額の単位は円
                      {candidate.amendedFromDocId ? `・元の書類 ${candidate.amendedFromDocId} より後の訂正を採用` : ''}</>}
                    </>
                  )}
                </div>
                <ul className="list-disc pl-5">
                  {candidate.issues.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </details>

            </div>
          </details>
        </div>
      ) : null}

      {done ? (
        <div className="space-y-0.5 rounded border border-success/30 bg-success-soft p-2 text-xs text-success">
          <div className="font-medium">反映し、保存しました</div>
          {done.applied.length > 0 ? <div>反映：{done.applied.join('／')}</div> : null}
          {(done.kept.length > 0 || done.unfetched.length > 0) && (
            <details>
              <summary className="cursor-pointer">保存結果の詳細</summary>
              {done.kept.map((t) => <div key={t}>{t}</div>)}
              {done.unfetched.length > 0 && <div className="text-slate-700">未取得：{done.unfetched.join('、')}</div>}
            </details>
          )}
        </div>
      ) : null}
    </div>
  );
}
