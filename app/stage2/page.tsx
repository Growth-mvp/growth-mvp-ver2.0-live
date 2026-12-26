// /app/stage2/page.tsx
'use client';
import { resolvePortfolioForStrategy } from '@/lib/stage1/businessPortfolio';
import StrategyGuard from '@/app/StrategyGuard';

import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { safeGetSession } from '@/utils/supabase/client';
import { formatMillion, safeNumber, toMillionYen, inferScaleToMillion, safeRatio, formatPct } from '@/utils/unit';
import { COMPANY_TARGET_UNIT_PRESETS as NS_UNIT_PRESETS, editableUnitOf, isPresetUnit } from '@/lib/stage2/companyTargetUnit';
import { buildSavePayload, useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { separateIssueIds, applyIssueEdits, effectiveIssueRows, externalAnalysisFingerprintOf, hasIssueEditDiff, isExternalAnalysisCurrent, isIssueAnalysisScopeCurrent, issueAnalysisFingerprintOf } from '@/lib/stage2/issueAnalysis';
import { useConsultFocus } from '@/hooks/useConsultFocus';
import type { ConsultFocus } from '@/lib/consult/consultFocus';
import {
  buildFinalDocumentConsultFocus,
  buildQuestionsConsultFocus,
  buildStage2TabConsultFocus,
  buildSwotConsultFocus,
  type StoryEditTarget,
} from '@/components/stage2/stage2ConsultFocus';
import { useUserStore } from '@/store/userStore';
import { buildStage2FinancePayload } from '@/utils/finance/stage2FinancePayload';
import { withoutCandidateState } from '@/lib/swot/candidatePool';
import { useAutoSave } from '@/hooks/useAutoSave';
import { resolveCeoIntentApply } from '@/lib/stage2/ceoIntent';
import { useIntentReflectStore } from '@/lib/stage2/intentReflectStore';
import AiHighlightListener from '@/components/AiHighlightListener';
import { useAiHighlightStore } from '@/store/aiHighlightStore';
import { REVEAL_FRESH_MS } from '@/lib/stage1/revealTargets';
import { useStage2CommandStore, type Stage2CommandKind } from '@/lib/stage2/stage2Command';
// PDF出力は /report/stage2-strategy プレビュー画面で行う
// PDF出力は /report/stage2-strategy プレビュー画面で行う
import {
  getStage1DataWithFallback,
  isSnapshotOfCompany,
  loadStage1SnapshotFromLocalStorage,
  loadStage2SnapshotFromLocalStorage,
  saveStage2SnapshotToLocalStorage,
  clearStage2Snapshot,
} from '@/utils/stageSnapshot';
import { getFullStrategyDataByCompany, saveStrategyData as saveStrategyDataApi } from '@/utils/supabase/strategy';
import { saveWithAudit } from '@/utils/persist/saveWithAudit';
import { stage2ConflictMessage, stage2SaveRevision } from '@/lib/strategy/stage2Save';
import {
  captureSaveScope,
  isSaveScopeCurrent,
  runInSaveScope,
  SAVE_SCOPE_CHANGED,
} from '@/lib/strategy/saveScope';
import { restoreWithAudit } from '@/utils/persist/restoreWithAudit';
import type { IssueBlock, MetricsSummary, StoryChapter, WinPatternCandidate, Stage2State, Stage2Answer, Stage2FinalDocumentEdits, Stage2DeepDive } from '@/types/strategy';
import { commitFinalStoryDraft, FINAL_STORY_INVALID_MESSAGE, FINAL_STORY_SAVE_FAILED_MESSAGE, incompleteChapterMessage, isSameStoryChapters } from '@/lib/stage2/finalStoryDraft';
import { authFetchJson, AuthFetchError } from '@/utils/authFetch';
import { aiFetchJson } from '@/utils/aiFetch';
import { AiProcessingBar } from '@/components/ui/AiProcessingStatus';
import { AutoResizeTextarea } from '@/components/ui/AutoResizeTextarea';
import { buildDeepDiveApplyPatch, isDeepDiveApplicable, isDeepDiveUnreflected } from '@/components/stage2/deepDiveApply';
import { stage2NextActionLine } from '@/lib/nextAction';
import { SwotOpportunityPanel } from '@/components/stage2/SwotOpportunityPanel';
import { extendPlanOf, isSameScope, opportunityCandidatesOf, selectedEntryOf } from '@/lib/swot/candidateView';
import type { OpportunityItem } from '@/lib/swot/opportunityAppend';
import { StrategyStoryPreview } from '@/components/stage2/StrategyStoryPreview';
import {
  generatedDocument,
  sameDocument,
  applyMidtermPatch,
  buildConfirmedDocumentEdits,
  buildStrategicAssumptions,
  findUnconfirmedChanges,
  markDraftChanged,
  mergeMidtermStrategyIntoDocumentEdits,
  pickDisplayedStory,
  pickFinancialTargets,
  withStoredConfirmedRecord,
  withMidtermSnapshot,
  resolveConclusion,
  resolveStrategicAssumptions,
  toConfirmedEdits,
  hasUnconfirmedRegeneratedDraft,
} from '@/lib/stage2/finalDocument';
import { runDocumentChecks, type DocumentCheckIssue } from '@/lib/stage2/documentChecks';
import { buildMidtermCandidates } from '@/lib/stage2/midtermCandidates';
import {
  STAGE2_QUESTIONS_12,
  STAGE2_CHAPTER_LABELS,
  STAGE2_MULTI_BUSINESS_HINT,
  STAGE2_MULTI_BUSINESS_HINT_IDS,
  getStage2QuestionById,
  mergeSavedAnswers12,
} from '@/lib/stage2/questions12';
import {
  DRAFT_CHAPTER_HEADINGS,
  extractStrategyConclusion,
  parseStrategyChapter,
  type DraftField,
} from '@/lib/stage2/draftStoryView';

/* ===================================================
 * ★ Zustand selector 参照安定化：無限ループ防止
 * =================================================== */
const EMPTY_ARR: any[] = [];

const TEMPLATE12 = STAGE2_QUESTIONS_12;

const CHAPTER_LABELS = STAGE2_CHAPTER_LABELS;

/* ===================================================
 * AI掘り下げ対象の4問（Version 1）
 * =================================================== */
const DEEP_DIVE_TARGET_IDS = new Set([
  'ch0-q1', // 危機認識
  'ch1-q1', // 5年後の市場
  'ch1-q2', // 顧客価値
  'ch1-q6', // やめること
]);

/* ===================================================
 * 安定した空配列参照（Zustand selector でのメモ化バイパス防止）
 * =================================================== */
const EMPTY_STORY_DRAFT = Object.freeze([]) as unknown as StoryChapter[];
const EMPTY_WIN_PATTERNS = Object.freeze([]) as unknown as WinPatternCandidate[];
const EMPTY_ANSWERS12 = Object.freeze([]) as unknown as Stage2Answer[];

/* ===================================================
 * answers12 同一判定（無限同期ループ防止）
 * =================================================== */
function hashAnswers12(a: Stage2Answer[] | undefined | null): string {
  if (!a || a.length === 0) return '';
  const slim = [...a]
    .map((x) => ({ id: x.id, answer: x.answer ?? '' }))
    .sort((p, q) => p.id.localeCompare(q.id));
  return JSON.stringify(slim);
}

/* ===================================================
 * 相談文脈用：画面の入力が正式に保存済みか
 * - dirty（未保存の変更あり）と boot.isSaving（保存中）のどちらでもなければ保存済み
 * - 保存中の値は保存完了まで未保存扱いにする
 * =================================================== */
function useStage2InputSaved(): boolean {
  const dirty = useStrategyStore((s: StrategyState) => s.dirty);
  const saving = useStrategyStore((s: StrategyState) => !!s.boot?.isSaving);
  return !dirty && !saving;
}

/* ===================================================
 * 小物：スクロール付き本文
 * =================================================== */
function ScrollText({
  children,
  maxH = 'max-h-[220px]',
  className = '',
}: {
  children: React.ReactNode;
  maxH?: string;
  className?: string;
}) {
  return <div className={`${maxH} overflow-auto pr-2 whitespace-pre-wrap break-words leading-relaxed ${className}`}>{children}</div>;
}


function ReadOnlyBlock({
  readOnly,
  children,
}: {
  readOnly: boolean;
  children: React.ReactNode;
}) {
  if (!readOnly) return <>{children}</>;

  const inertProps: Record<string, boolean> = { inert: true };
  return (
    <div className="relative" {...inertProps}>
      <div className="pointer-events-none opacity-80">{children}</div>
      <div className="absolute inset-0 rounded-md" aria-hidden="true" />
    </div>
  );
}

/* ===================================================
 * StepperTabs（再編版）
 * =================================================== */
type TabId = 'input' | 'issues' | 'draft' | 'final';

interface StepperTabsProps {
  activeTab: TabId;
  onChange: (tab: TabId) => void;

  // enable/complete 判定用
  canOpenDraft: boolean;
  hasDraft: boolean;
  hasFinal: boolean;
  hasIssues: boolean;
}

function StepperTabs({ activeTab, onChange, canOpenDraft, hasDraft, hasFinal, hasIssues }: StepperTabsProps) {
  const tabs: {
    id: TabId;
    label: string;
    enabled: boolean;
    completed: boolean;
    warning?: boolean;
  }[] = [
    { id: 'input', label: '入力', enabled: true, completed: false },
    { id: 'issues', label: '市場分析', enabled: true, completed: hasIssues },
    { id: 'draft', label: '戦略議論', enabled: canOpenDraft, completed: hasDraft },
    { id: 'final', label: '最終確定', enabled: hasFinal, completed: hasFinal },
  ];

  return (
    <div className="flex items-center gap-3 bg-white/60 xl:dark:bg-white/5 rounded-2xl border border-black/10 shadow-sm backdrop-blur-md p-3">
      {tabs.map((tab, index) => {
        const isActive = activeTab === tab.id;
        const isDisabled = !tab.enabled;

        return (
          <React.Fragment key={tab.id}>
            <button
              onClick={() => !isDisabled && onChange(tab.id)}
              disabled={isDisabled}
              className={`relative px-5 py-3 rounded-xl text-sm font-medium transition-all flex items-center gap-2 ${
                isActive
                  ? 'bg-accent-action text-white shadow-lg ring-2 ring-accent/30'
                  : isDisabled
                  ? 'bg-gray-100 xl:dark:bg-gray-800/50 text-gray-400 xl:dark:text-gray-600 cursor-not-allowed'
                  : 'bg-white xl:dark:bg-gray-800 text-gray-700 xl:dark:text-gray-300 hover:bg-gray-50 xl:dark:hover:bg-gray-700 border border-gray-200 xl:dark:border-gray-700'
              }`}
            >
              {tab.completed && (
                <span className="w-5 h-5 rounded-full bg-success text-white flex items-center justify-center text-xs">✓</span>
              )}
              {!tab.completed && isDisabled && (
                <span className="w-5 h-5 rounded-full bg-gray-300 xl:dark:bg-gray-700 text-gray-500 xl:dark:text-gray-600 flex items-center justify-center text-xs">
                  🔒
                </span>
              )}
              <span>{tab.label}</span>
              {tab.warning && <span className="absolute -top-1 -right-1 w-3 h-3 bg-caution rounded-full animate-pulse" />}
            </button>
            {index < tabs.length - 1 && <div className="w-8 h-0.5 bg-gray-200 xl:dark:bg-gray-700" />}
          </React.Fragment>
        );
      })}
    </div>
  );
}

/* ===================================================
 * 勝ち筋一覧（選択なし・全文表示版）
 * =================================================== */
function WinPatternList({ candidates }: { candidates: WinPatternCandidate[] }) {
  if (!candidates || candidates.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-gray-300 bg-gray-50/50 p-8 text-center xl:xl:dark:border-gray-600 xl:xl:dark:bg-gray-800/50">
        <h4 className="text-base font-medium text-gray-600 mb-2 xl:xl:dark:text-gray-400">勝ち筋（未生成）</h4>
        <p className="text-sm text-gray-400 xl:dark:text-gray-500">先に「たたき台を生成」を実行してください</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-black/10 bg-white/70 shadow-sm backdrop-blur-md p-6 xl:xl:dark:bg-white/5">
      <h3 className="text-lg font-semibold text-gray-800 mb-2 xl:xl:dark:text-gray-200">勝ち筋（候補一覧）</h3>
      <p className="text-sm text-gray-500 mb-4 xl:xl:dark:text-gray-400">
        勝ち筋は“選択必須”にはせず、経営の議論材料として一覧提示します（最終生成時は内部的に先頭候補を参照します）。
      </p>

      <div className="max-h-[520px] overflow-auto pr-2 space-y-3">
        {candidates.map((wp) => (
          <div key={wp.id} className="w-full text-left p-4 rounded-lg border border-gray-200 bg-white/50 xl:xl:dark:border-gray-700 xl:xl:dark:bg-white/5">
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-800 xl:xl:dark:text-gray-200">{wp.name}</span>
            </div>

            {wp.valueDrivers?.length > 0 && (
              <div className="flex gap-1 mt-2 flex-wrap">
                {wp.valueDrivers.map((vd, i) => (
                  <span key={i} className="text-xs bg-bluegray-mist text-bluegray-deep px-2 py-0.5 rounded xl:xl:dark:bg-bluegray-deep/40 xl:xl:dark:text-bluegray-light">
                    {vd}
                  </span>
                ))}
              </div>
            )}

            {wp.rationale && (
              <div className="mt-2 text-xs text-gray-600 xl:xl:dark:text-gray-400">
                <ScrollText maxH="max-h-[140px]">{wp.rationale}</ScrollText>
              </div>
            )}

            {wp.tradeoffs && (
              <div className="mt-2 text-xs text-amber-600 xl:xl:dark:text-amber-400">
                <ScrollText maxH="max-h-[100px]">⚠ {wp.tradeoffs}</ScrollText>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ===================================================
 * 最終ストーリープレビュー（全文表示）
 * =================================================== */
function describeDocumentIssue(issue: DocumentCheckIssue): string {
  switch (issue.kind) {
    case 'target_mismatch':
      return `${issue.metric}：本文の記述が登録済みの業績目標（${issue.targetText}）と一致しません。`;
    case 'internal_term':
      return '本文に社内の工程名（STAGE○）が含まれています。本文編集で「事業・部門」などの表現に直してください。';
    case 'midterm_missing':
      return '中計設計が未生成です。「経営戦略を生成」で再生成するか、本文編集の画面で入力してください。';
    case 'field_missing':
      return `${issue.label}が未入力です。事業別・部門別の戦略に使われるため、確定前に入力してください。`;
  }
}

function DocumentCheckNotice({ issues }: { issues: DocumentCheckIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 space-y-2">
      <p className="font-semibold">確定前に確認してください</p>
      <ul className="list-disc pl-5 space-y-1">
        {issues.map((issue, i) => (
          <li key={i}>
            {describeDocumentIssue(issue)}
            {(issue.kind === 'target_mismatch' || issue.kind === 'internal_term') && (
              <ul className="list-[circle] pl-5 text-xs text-amber-800">
                {issue.kind === 'target_mismatch'
                  ? issue.mentions.map((m, j) => <li key={j}>「…{m}…」</li>)
                  : issue.snippets.map((m, j) => <li key={j}>「…{m}…」</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FinalStoryPreview({ finalStory }: { finalStory: StoryChapter[] }) {
  if (!finalStory || finalStory.length === 0) return null;

  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-6">
      <h3 className="mb-4 text-[18px] font-medium text-zinc-900">社員に伝えたい「経営の意図」</h3>
      <div className="space-y-4">
        {finalStory.map((chapter, i) => (
          <div key={i} className="border-l-2 border-zinc-300 pl-4">
            <h4 className="mb-1 text-[15px] font-medium text-zinc-800">{chapter.title}</h4>
            <div className="text-sm text-gray-700 whitespace-pre-wrap break-words leading-relaxed xl:xl:dark:text-gray-300">
              {stripIssueSummaryFromDisplay(chapter.body)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ===================================================
 * ★ 経営層向けドキュメント表示（社員に伝えたい「経営の意図」）
 * - 4章の構成・本文は一切変更せず、「見せ方」のみ戦略書品質で表示
 * - 表紙ヘッダー（タイトル・会社名・ステータス）→ 構成（目次）→ 各章本文
 * - 本文は段落単位で組版（明朝系・字間/行間を文書向けに調整）
 * =================================================== */
function ExecutiveStoryDocument({
  story,
  finalized,
}: {
  story: StoryChapter[];
  finalized: boolean;
}) {
  const companyName = useStrategyStore((s: StrategyState) => (s as any).companyName as string | undefined);

  if (!story || story.length === 0) return null;

  const renderBody = (body: string) => {
    const cleaned = stripIssueSummaryFromDisplay(body ?? '');
    const paragraphs = cleaned
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paragraphs.length === 0) {
      return <p className="text-sm text-gray-400 xl:xl:dark:text-gray-500">（本文未入力）</p>;
    }
    return paragraphs.map((p, i) => (
      <p
        key={i}
        className="whitespace-pre-wrap break-words text-justify leading-[2.05] tracking-[0.015em] text-[15px] text-gray-800 xl:xl:dark:text-gray-200"
      >
        {p}
      </p>
    ));
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm xl:xl:dark:border-gray-700 xl:xl:dark:bg-gray-900">
      {/* 表紙ヘッダー */}
      <div className="border-b bg-white px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10 border-gray-200 xl:xl:dark:border-slate-800 xl:xl:dark:bg-slate-900">
        <p className="text-[11px] font-semibold uppercase tracking-[0.35em] text-gray-400 xl:xl:dark:text-slate-400">
          Mid-Term Management Plan
        </p>
        <h2 className="mt-3 text-2xl font-semibold tracking-wide text-gray-900 sm:text-3xl xl:xl:dark:text-white">
          全社戦略ストーリー
        </h2>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {companyName && <span className="text-sm font-medium text-gray-600 xl:xl:dark:text-slate-300">{companyName}</span>}
          <span
            className={[
              'rounded-full border px-3 py-1 text-[11px] font-semibold',
              finalized
                ? 'border-success/40 bg-success-soft text-success'
                : 'border-amber-400/40 bg-amber-500/15 text-amber-300',
            ].join(' ')}
          >
            {finalized ? '確定版' : 'ドラフト（確定前）'}
          </span>
        </div>
      </div>

      {/* 構成（目次） */}
      <div className="border-b border-gray-200 px-4 py-4 sm:px-6 sm:py-5 md:px-8 md:py-6 xl:xl:dark:border-gray-700">
        <p className="text-[11px] font-semibold tracking-[0.3em] text-gray-400 xl:xl:dark:text-gray-500">構成</p>
        <div className="mt-3 grid gap-x-10 gap-y-2 sm:grid-cols-2">
          {story.map((ch, i) => (
            <div key={i} className="flex items-baseline gap-3">
              <span className="shrink-0 text-xs font-semibold text-slate-500 xl:xl:dark:text-slate-400">
                第{i + 1}章
              </span>
              <span className="text-sm font-medium text-gray-800 xl:xl:dark:text-gray-200">{ch.title}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 各章本文 */}
      <div className="space-y-6 sm:space-y-8 md:space-y-12 px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10">
        {story.map((ch, i) => (
          <section key={i}>
            <div className="flex items-center gap-4">
              <span className="shrink-0 text-xs font-semibold tracking-[0.25em] text-slate-500 xl:xl:dark:text-slate-400">
                第{i + 1}章
              </span>
              <span className="h-px flex-1 bg-gray-200 xl:xl:dark:bg-gray-700" />
            </div>
            <h3 className="mt-3 font-serif text-xl font-semibold leading-snug text-gray-900 sm:text-[22px] xl:xl:dark:text-gray-50">
              {ch.title}
            </h3>
            <div className="mt-5 space-y-5 font-serif">{renderBody(ch.body)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

/* ===================================================
 * ★STEP11: 中計設計パネル削除
 * - StrategyStoryPreview 内の MidtermDesignBox に統合済み
 * - 重複表示を回避するため削除
 * =================================================== */

/* ===================================================
 * 現状→目標 KPIブリッジ（Apple風UI）
 * ★ TASK A: 売上・営業利益の現状→目標を可視化（百万円表示）
 * =================================================== */
type KPIBridgeData = {
  current: number | null;
  target: number | null;
};

interface CurrentToTargetPanelProps {
  revenue: KPIBridgeData;
  operatingProfit: KPIBridgeData;
}

// ★ TASK A-1: 単位変換（兆円/円/百万円を自動判定）
// 入力値の大きさに応じて、百万円スケールに統一する純関数
function toMillion(v: number | null | undefined): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const a = Math.abs(v);

  // 兆円っぽい（0.0xx, 0.x, 数十まで）→ x * 1_000_000
  if (a > 0 && a < 100) return v * 1_000_000;

  // 円っぽい（百万を超える生値） → x / 1_000_000
  if (a >= 1_000_000) return v / 1_000_000;

  // 百万円っぽい → そのまま
  return v;
}

// fmtMillion は utils/unit.ts の formatMillion に統一
function fmtMillion(yen: number | null | undefined): string {
  return formatMillion(yen, 0);
}

// ★ fmtDelta - 値は既に百万円スケール（toMillionYen で統一済み）
function fmtDelta(current: number | null | undefined, target: number | null | undefined): { delta: string; rate: string } {
  if (current === null || current === undefined || target === null || target === undefined) {
    return { delta: '—', rate: '—' };
  }
  const d = target - current;
  // ★ 値は既に百万円スケールなので、そのまま四捨五入して表示
  const deltaStr = d >= 0 ? `+${Math.round(d).toLocaleString('ja-JP')}` : `${Math.round(d).toLocaleString('ja-JP')}`;
  if (current === 0) {
    return { delta: deltaStr, rate: '—' };
  }
  const rate = ((d / current) * 100).toFixed(1);
  return { delta: deltaStr, rate: `${rate}%` };
}

/**
 * PositiveOnlyBarCard - 売上用（常に正の値）
 * 2本の太い縦棒（現状/目標）を表示
 */
function PositiveOnlyBarCard({
  title,
  current,
  target,
}: {
  title: string;
  current: number | null;
  target: number | null;
}) {
  // ★ 高さ計算（相対値）
  const safeMax = Math.max(current ?? 0, target ?? 0, 1);
  const currentHeightPct = current !== null ? (current / safeMax) * 100 : 0;
  const targetHeightPct = target !== null ? (target / safeMax) * 100 : 0;

  // ★ 達成率計算（utils/unit.ts の safeRatio を使用）
  const achievementRate = safeRatio(current, target);

  // ★ 差分計算
  const delta = current !== null && target !== null ? target - current : null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white/50 backdrop-blur-sm p-5 xl:xl:dark:border-gray-700 xl:xl:dark:bg-white/5">
      {/* タイトル */}
      <div className="flex items-center justify-between mb-4">
        <h5 className="text-sm font-semibold text-gray-800 xl:xl:dark:text-gray-200">{title}</h5>
        <span className="text-xs text-gray-500 xl:xl:dark:text-gray-400">百万円</span>
      </div>

      {/* 棒グラフ（太い縦棒） - 親に固定高さを付与して % が成立するようにする */}
      <div className="relative h-48 flex items-end justify-center gap-6 mb-4">
        {/* 現状 */}
        <div className="flex flex-col items-center gap-2 h-full">
          <div className="flex-1 flex items-end justify-center">
            <div
              className="bg-slate-600 rounded-t transition-all shadow-md xl:xl:dark:bg-slate-400"
              style={{
                width: '22px',
                height: `${Math.max(currentHeightPct, 2)}%`,
              }}
            />
          </div>
          {current !== null && (
            <div className="text-xs font-semibold text-gray-700 text-center whitespace-nowrap xl:xl:dark:text-gray-300">
              {formatMillion(current)}
            </div>
          )}
          <div className="text-xs text-gray-500">現状</div>
        </div>

        {/* 目標 */}
        <div className="flex flex-col items-center gap-2 h-full">
          <div className="flex-1 flex items-end justify-center">
            <div
              className="bg-blue-500 rounded-t transition-all shadow-md xl:xl:dark:bg-blue-400"
              style={{
                width: '22px',
                height: `${Math.max(targetHeightPct, 2)}%`,
              }}
            />
          </div>
          {target !== null && (
            <div className="text-xs font-semibold text-blue-700 text-center whitespace-nowrap xl:xl:dark:text-blue-300">
              {formatMillion(target)}
            </div>
          )}
          <div className="text-xs text-gray-500">目標</div>
        </div>
      </div>

      {/* 下段：差分・達成率 */}
      <div className="border-t border-gray-200 pt-3 flex justify-between text-xs text-gray-600 xl:xl:dark:border-gray-700 xl:xl:dark:text-gray-400">
        <span>
          差分: {delta !== null ? formatMillion(delta) : '—'}
        </span>
        <span>
          達成率: {achievementRate !== null ? formatPct(achievementRate) : '—'}
        </span>
      </div>
    </div>
  );
}

/**
 * DivergingBarCard - 営業利益用（正負両対応、0ライン表示）
 * 0ラインを中心に、上下に棒が伸びる
 */
function DivergingBarCard({
  title,
  current,
  target,
}: {
  title: string;
  current: number | null;
  target: number | null;
}) {
  // ★ 高さ計算（0ラインを基準）
  const absMax = Math.max(Math.abs(current ?? 0), Math.abs(target ?? 0), 1);
  const currentHeightPct = current !== null ? Math.abs(current) / absMax * 100 : 0;
  const targetHeightPct = target !== null ? Math.abs(target) / absMax * 100 : 0;

  // ★ 達成率（targetが正の場合のみ計算）
  const achievementRate = target !== null && target > 0 ? safeRatio(current, target) : null;

  // ★ 差分計算
  const delta = current !== null && target !== null ? target - current : null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white/50 backdrop-blur-sm p-5 xl:xl:dark:border-gray-700 xl:xl:dark:bg-white/5">
      {/* タイトル */}
      <div className="flex items-center justify-between mb-4">
        <h5 className="text-sm font-semibold text-gray-800 xl:xl:dark:text-gray-200">{title}</h5>
        <span className="text-xs text-gray-500 xl:xl:dark:text-gray-400">百万円</span>
      </div>

      {/* 0ラインを含む棒グラフ（上下 50% の "確定高さ" を用意して % を成立させる） */}
      <div className="relative h-48 flex justify-center gap-8 mb-4">
        {/* 0ライン */}
        <div
          className="absolute left-0 right-0 h-px bg-gray-400 xl:xl:dark:bg-gray-600"
          style={{ top: '50%' }}
        />

        {/* 現状 */}
        <div className="relative w-12 flex flex-col items-center">
          {/* +（上側 50%） */}
          {current !== null && current > 0 && (
            <div
              className="absolute bottom-1/2 left-1/2 -translate-x-1/2 flex flex-col items-center justify-end"
              style={{ height: '50%' }}
            >
              <div
                className="bg-bluegray-light rounded-t transition-all shadow-md xl:xl:dark:bg-bluegray"
                style={{
                  width: '22px',
                  height: `${Math.max(currentHeightPct, 2)}%`,
                }}
              />
              <div className="text-xs font-semibold text-bluegray-deep mt-1 text-center whitespace-nowrap xl:xl:dark:text-bluegray-light">
                {formatMillion(current)}
              </div>
            </div>
          )}

          {/* -（下側 50%） */}
          {current !== null && current < 0 && (
            <div
              className="absolute top-1/2 left-1/2 -translate-x-1/2 flex flex-col items-center justify-start"
              style={{ height: '50%' }}
            >
              <div
                className="bg-red-500 rounded-b transition-all shadow-md xl:xl:dark:bg-red-400"
                style={{
                  width: '22px',
                  height: `${Math.max(currentHeightPct, 2)}%`,
                }}
              />
              <div className="text-xs font-semibold text-red-700 mt-1 text-center whitespace-nowrap xl:xl:dark:text-red-300">
                {formatMillion(current)}
              </div>
            </div>
          )}

          <div className="absolute -bottom-6 text-xs text-gray-500 whitespace-nowrap">
            現状
          </div>
        </div>

        {/* 目標 */}
        <div className="relative w-12 flex flex-col items-center">
          {/* +（上側 50%） */}
          {target !== null && target > 0 && (
            <div
              className="absolute bottom-1/2 left-1/2 -translate-x-1/2 flex flex-col items-center justify-end"
              style={{ height: '50%' }}
            >
              <div
                className="bg-bluegray rounded-t transition-all shadow-md xl:xl:dark:bg-bluegray-light"
                style={{
                  width: '22px',
                  height: `${Math.max(targetHeightPct, 2)}%`,
                }}
              />
              <div className="text-xs font-semibold text-bluegray-deep mt-1 text-center whitespace-nowrap xl:xl:dark:text-bluegray-light">
                {formatMillion(target)}
              </div>
            </div>
          )}

          {/* -（下側 50%） */}
          {target !== null && target < 0 && (
            <div
              className="absolute top-1/2 left-1/2 -translate-x-1/2 flex flex-col items-center justify-start"
              style={{ height: '50%' }}
            >
              <div
                className="bg-red-500 rounded-b transition-all shadow-md xl:xl:dark:bg-red-400"
                style={{
                  width: '22px',
                  height: `${Math.max(targetHeightPct, 2)}%`,
                }}
              />
              <div className="text-xs font-semibold text-red-700 mt-1 text-center whitespace-nowrap xl:xl:dark:text-red-300">
                {formatMillion(target)}
              </div>
            </div>
          )}

          <div className="absolute -bottom-6 text-xs text-gray-500 whitespace-nowrap">
            目標
          </div>
        </div>
      </div>

      <div className="h-6" />

      {/* 下段：差分・達成率 */}
      <div className="border-t border-gray-200 pt-3 flex justify-between text-xs text-gray-600 xl:xl:dark:border-gray-700 xl:xl:dark:text-gray-400">
        <span>
          差分: {delta !== null ? formatMillion(delta) : '—'}
        </span>
        <span>
          達成率: {achievementRate !== null ? formatPct(achievementRate) : '—'}
        </span>
      </div>
    </div>
  );
}

/**
 * FinancialTargetGapPanel - 経営層向けの数値目標サマリー
 * - 戦略書上部で「何をどこまで伸ばすのか」を一目で示す
 * - 内部値は百万円、画面表示は億円中心
 */
function formatOkuFromMillion(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const oku = value / 100;
  return `${Math.round(oku).toLocaleString('ja-JP')}億円`;
}

function FinancialTargetMetricCard({
  title,
  current,
  target,
}: {
  title: string;
  current: number | null;
  target: number | null;
}) {
  const delta = current != null && target != null ? target - current : null;
  const achievementRate = target != null && target !== 0 && current != null ? current / target : null;
  const progressPct = achievementRate != null ? Math.max(0, Math.min(100, achievementRate * 100)) : 0;
  const deltaIsPositive = delta == null || delta >= 0;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm xl:dark:border-slate-700 xl:dark:bg-slate-900/60">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">Target KPI</p>
          <h5 className="mt-1 text-base font-bold text-slate-950 xl:dark:text-slate-50">{title}</h5>
        </div>
        <div className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600 xl:dark:border-slate-700 xl:dark:bg-slate-800 xl:dark:text-slate-300">
          達成率 {achievementRate != null ? formatPct(achievementRate) : '—'}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-slate-50 p-4 xl:dark:bg-slate-800/80">
          <p className="text-xs font-semibold text-slate-500 xl:dark:text-slate-400">現状</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-slate-950 xl:dark:text-white">{formatOkuFromMillion(current)}</p>
          <p className="mt-1 text-[11px] text-slate-400">{current != null ? `${Math.round(current).toLocaleString('ja-JP')}百万円` : '—'}</p>
        </div>
        <div className="rounded-xl bg-blue-50 p-4 xl:dark:bg-blue-950/30">
          <p className="text-xs font-semibold text-blue-700 xl:dark:text-blue-300">目標</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-blue-800 xl:dark:text-blue-200">{formatOkuFromMillion(target)}</p>
          <p className="mt-1 text-[11px] text-blue-500/80">{target != null ? `${Math.round(target).toLocaleString('ja-JP')}百万円` : '—'}</p>
        </div>
      </div>

      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between text-xs text-slate-500 xl:dark:text-slate-400">
          <span>現状から目標への進捗</span>
          <span>{achievementRate != null ? formatPct(achievementRate) : '—'}</span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-slate-100 xl:dark:bg-slate-800">
          <div
            className="h-full rounded-full bg-slate-900 transition-all xl:dark:bg-blue-400"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4 text-sm xl:dark:border-slate-800">
        <span className="font-medium text-slate-500 xl:dark:text-slate-400">必要な上積み</span>
        <span className={`font-bold ${deltaIsPositive ? 'text-bluegray-deep xl:dark:text-bluegray-light' : 'text-success xl:dark:text-accent-soft'}`}>
          {delta != null ? `${delta >= 0 ? '+' : ''}${formatOkuFromMillion(delta)}` : '—'}
        </span>
      </div>
    </div>
  );
}

function CurrentToTargetPanel({ revenue, operatingProfit }: CurrentToTargetPanelProps) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm xl:dark:border-slate-700 xl:dark:bg-slate-950/60 md:p-8">
      <div className="mb-6 flex flex-col gap-2 border-b border-slate-100 pb-5 xl:dark:border-slate-800">
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-blue-700 xl:dark:text-blue-300">Financial Target</p>
        <h3 className="text-xl font-bold text-slate-950 xl:dark:text-slate-50">数値目標と達成ギャップ</h3>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 xl:dark:text-slate-400">
          この戦略により、売上・営業利益の成長目標を実現し、持続的な収益基盤への転換を目指します。
          現在値と目標値の差分を明確にし、STAGE3以降の部門戦略・KPI設計に接続します。
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <FinancialTargetMetricCard title="売上" current={revenue.current} target={revenue.target} />
        <FinancialTargetMetricCard title="営業利益" current={operatingProfit.current} target={operatingProfit.target} />
      </div>
    </section>
  );
}

/* ===================================================
 * GlassCard（再利用）
 * =================================================== */
function GlassCard({
  title,
  children,
  hint,
}: {
  title: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="relative rounded-2xl border border-zinc-200 bg-white xl:dark:bg-white/5">
      <div className="p-4 md:p-5">
        <div className="mb-3 text-[17px] font-medium text-zinc-900 xl:dark:text-gray-200">{title}</div>
        {hint && <p className="mb-3 text-[13px] leading-relaxed text-zinc-600 xl:dark:text-gray-400">{hint}</p>}
        {children}
      </div>
    </div>
  );
}

/* ===================================================
 * IssueBlockプレビュー（全文＋スクロール）
 * =================================================== */
function IssueBlockPreview({
  issueBlocks,
  metricsSummary,
  source,
  collapsed,
  onToggle,
}: {
  issueBlocks: IssueBlock[];
  metricsSummary: MetricsSummary;
  source: 'store' | 'localStorage' | 'supabase' | 'none';
  collapsed: boolean;
  onToggle: () => void;
}) {
  const sourceLabel = {
    store: 'ストア',
    localStorage: 'ローカル保存',
    supabase: 'サーバー',
    none: '未取得',
  }[source];

  return (
    <div className="rounded-2xl border border-black/10 bg-white/60 xl:dark:bg-white/5 shadow-sm backdrop-blur-md">
      <button onClick={onToggle} className="w-full flex items-center justify-between p-4 text-left">
        <div>
          <h3 className="font-semibold text-gray-800 xl:dark:text-gray-200">STAGE1 論点（{issueBlocks.length}件）</h3>
          <span className="text-xs text-gray-500">取得元: {sourceLabel}</span>
        </div>
        <span className="text-gray-400">{collapsed ? '▼' : '▲'}</span>
      </button>

      {!collapsed && (
        <div className="px-4 pb-4 space-y-3">
          {(metricsSummary?.roic !== undefined ||
            metricsSummary?.wacc !== undefined ||
            metricsSummary?.pbr !== undefined ||
            (metricsSummary as any)?.revenueCagrPct !== undefined) && (
            <div className="text-xs text-gray-600 xl:dark:text-gray-400 bg-gray-50 xl:dark:bg-gray-800 rounded p-2">
              <div className="grid grid-cols-2 gap-1">
                {metricsSummary?.roic !== undefined && <span>ROIC: {metricsSummary.roic.toFixed(1)}%</span>}
                {metricsSummary?.wacc !== undefined && <span>WACC: {metricsSummary.wacc.toFixed(1)}%</span>}
                {metricsSummary?.pbr !== undefined && <span>PBR: {metricsSummary.pbr.toFixed(2)}倍</span>}
                {(metricsSummary as any)?.revenueCagrPct !== undefined && (
                  <span>売上CAGR: {(metricsSummary as any).revenueCagrPct.toFixed(1)}%</span>
                )}
              </div>
            </div>
          )}

          <div className="max-h-[420px] overflow-auto pr-2 space-y-3">
            {issueBlocks.map((issue, i) => (
              <div key={i} className="border-l-2 border-blue-400 pl-3 py-1">
                <div className="font-medium text-sm text-gray-800 xl:dark:text-gray-200">{issue.title || `論点 ${i + 1}`}</div>

                {issue.description && (
                  <div className="text-xs text-gray-600 xl:dark:text-gray-400 mt-1">
                    <ScrollText maxH="max-h-[140px]">{issue.description}</ScrollText>
                  </div>
                )}

                {issue.linkedMetrics?.length > 0 && (
                  <div className="flex gap-1 mt-2 flex-wrap">
                    {issue.linkedMetrics.map((m) => (
                      <span key={m} className="text-xs bg-blue-100 xl:dark:bg-blue-900 text-blue-700 xl:dark:text-blue-300 px-1.5 py-0.5 rounded">
                        {m}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ===================================================
 * CEO Intent セクション
 * =================================================== */
function CEOIntentSection() {
  const setCeoIntent = useStrategyStore((s: StrategyState) => s.setCeoIntent);
  const ceoIntent = useStrategyStore((s: StrategyState) => s.ceoIntent ?? '');
  const stage2CompanyId = useStrategyStore((s: StrategyState) => s.companyId ?? '');
  const stage2StrategyId = useStrategyStore((s: StrategyState) => s.strategyId ?? '');
  const pendingIntent = useIntentReflectStore((st) => st.pending);
  const clearPendingIntent = useIntentReflectStore((st) => st.clearPending);
  const [intentNotice, setIntentNotice] = useState('');

  // AI経営コンサルタントの相談から作った思いを、既存の文章を消さずに末尾へ追記する（対象の会社・戦略が違えば破棄する）
  useEffect(() => {
    if (!pendingIntent) return;
    clearPendingIntent();
    const next = resolveCeoIntentApply({
      pending: pendingIntent,
      screen: { companyId: stage2CompanyId, strategyId: stage2StrategyId },
      current: useStrategyStore.getState().ceoIntent ?? '',
    });
    if (next === null) return;
    setCeoIntent(next);
    setIntentNotice('AI経営コンサルタントの相談から、経営者の思いを入れました。内容を編集できます。入力内容は自動で保存されます。');
  }, [pendingIntent, stage2CompanyId, stage2StrategyId, clearPendingIntent, setCeoIntent]);

  return (
    <div data-ai-target="stage2.ceoIntent" className="rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-6">
      <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200 mb-4">経営者の思い</h3>

      <GlassCard title="経営者の思い" hint="原点・譲れない価値観・実現したい未来など、企業の根底にある思いを記入してください。右側のAI経営コンサルタントの回答で「STAGE2に反映」を押すと、相談の中の経営者ご自身の思いを、この欄の末尾に追記できます。">
        <AutoResizeTextarea
          value={ceoIntent}
          onChange={(e) => setCeoIntent(e.target.value)}
          placeholder="例：なぜこの会社を続けるのか / 何を実現したいのか / 譲れない価値観…"
          className="min-h-[120px] w-full rounded-xl border border-black/10 bg-white/70 px-3 py-3 text-sm text-gray-800 shadow-inner placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-black/10"
          minRows={6}
          maxRows={32}
        />
        {intentNotice ? <p className="mt-2 text-xs text-gray-600">{intentNotice}</p> : null}
      </GlassCard>
    </div>
  );
}

/* ===================================================
 * MVVセクション
 * =================================================== */
function MVVSection() {
  const setMVV = useStrategyStore((s: StrategyState) => s.setMVV);
  const mission = useStrategyStore((s: StrategyState) => s.mission ?? '');
  const vision = useStrategyStore((s: StrategyState) => s.vision ?? '');
  const value = useStrategyStore((s: StrategyState) => s.value ?? '');

  return (
    <div data-ai-target="stage2.mvv" className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200 mb-4">MVV（ミッション・ビジョン・バリュー）</h3>

      <GlassCard title="Mission（ミッション）" hint="会社が存在する理由。短く、覚えやすく。">
        <AutoResizeTextarea
          value={mission}
          onChange={(e) => setMVV({ mission: e.target.value })}
          placeholder="例：私たちは〇〇で社会の課題を解決します。"
          className="min-h-[100px] w-full rounded-xl border border-black/10 bg-white/70 px-3 py-3 text-sm text-gray-800 shadow-inner placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-black/10"
          minRows={4}
          maxRows={24}
        />
      </GlassCard>

      <GlassCard title="Vision（ビジョン）" hint="目指す未来像。5〜10年後に到達したい状態。">
        <AutoResizeTextarea
          value={vision}
          onChange={(e) => setMVV({ vision: e.target.value })}
          placeholder="例：〇〇領域で最も信頼される企業になる。"
          className="min-h-[100px] w-full rounded-xl border border-black/10 bg-white/70 px-3 py-3 text-sm text-gray-800 shadow-inner placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-black/10"
          minRows={4}
          maxRows={24}
        />
      </GlassCard>

      <GlassCard title="Value（バリュー）" hint="日々の意思決定の拠り所。3〜5語で要点を。">
        <AutoResizeTextarea
          value={value}
          onChange={(e) => setMVV({ value: e.target.value })}
          placeholder="例：挑戦／誠実／共創"
          className="min-h-[100px] w-full rounded-xl border border-black/10 bg-white/70 px-3 py-3 text-sm text-gray-800 shadow-inner placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-black/10"
          minRows={4}
          maxRows={24}
        />
      </GlassCard>
    </div>
  );
}

/* ===================================================
 * O/T提案セクション（候補表示・追加）
 * =================================================== */
/** O/T 生成・追加探索の失敗を、利用者向けの文にする（詳細は表示しない） */
function otErrorMessage(e: unknown): string {
  if (e instanceof AuthFetchError) {
    if (e.code === 'AUTH_NO_SESSION') return 'セッションが切れています。ログインし直してください。';
    if (e.status === 403) return '権限がありません。';
    if (e.status === 401) return '認証に失敗しました。ログインし直してください。';
    if (e.status === 429) return '現在アクセスが集中しています。少し時間をおいて再度お試しください。';
    if (e.status === 502 || e.status === 504) return '提案の生成が完了しませんでした（時間切れ、または一時的な障害）。時間をおいて再度お試しください。';
    return e.bodyText || e.message || 'O/Tの提案生成に失敗しました';
  }
  return e instanceof Error ? e.message : 'O/Tの提案生成に失敗しました';
}

/* ===================================================
 * ★ 業績目標 (companyTargets) セクション
 * =================================================== */
interface CompanyTargetsSectionProps {
  companyTargets: any[];
  issueBlocks: any[];
}

const NS_LABEL_PRESETS = [
  '売上',
  '営業利益',
  '粗利',
  'EBITDA',
  '営業利益率',
  'ROIC',
  'フリーキャッシュフロー',
  '受注高',
  '顧客数',
  '解約率',
] as const;

type PrioritySimple = 'primary' | 'secondary' | 'reference';

function priorityLabel(p?: PrioritySimple) {
  if (p === 'primary') return '主KPI';
  if (p === 'secondary') return '副KPI';
  return '参考';
}

function CompanyTargetsSection({ companyTargets: _unused, issueBlocks }: CompanyTargetsSectionProps) {
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    labelPreset: '売上',
    labelOther: '',
    unit: '百万円',
    base: '',
    dueYear: '',
    prioritySimple: 'primary' as PrioritySimple, // 任意
    rationale: '',
    linkedIssueIds: [] as string[],
  });

  // ★ store から直接読み取り（props に依存しない）
  const companyTargets = useStrategyStore((s: StrategyState) => (s as any).companyTargets || EMPTY_ARR);
  const addCompanyTarget = useStrategyStore((s: StrategyState) => (s as any).addCompanyTarget);
  const updateCompanyTarget = useStrategyStore((s: StrategyState) => (s as any).updateCompanyTarget);
  const removeCompanyTarget = useStrategyStore((s: StrategyState) => (s as any).removeCompanyTarget);

  const resolvedLabel =
    formData.labelPreset === 'その他' ? formData.labelOther.trim() : formData.labelPreset;

  const resetForm = () => {
    setFormData({
      labelPreset: '売上',
      labelOther: '',
      unit: '百万円',
      base: '',
      dueYear: '',
      prioritySimple: 'primary',
      rationale: '',
      linkedIssueIds: [],
    });
    setIsAddingNew(false);
    setEditingId(null);
  };

  const handleAdd = () => {
    if (!resolvedLabel || !formData.base) {
      alert('ラベル と 目標値 は必須です');
      return;
    }

    const newId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `target_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // ★ A版：数値本体は base のみ（low/high はUIから除外）
    const newTarget = {
      id: newId,
      label: resolvedLabel,
      unit: formData.unit || '',
      base: Number(formData.base) || 0,
      dueYear: formData.dueYear ? Number(formData.dueYear) : undefined,
      // 互換：既存 priority:number を壊さないため、prioritySimple を主に使い、priority は表示用にマップ
      prioritySimple: formData.prioritySimple,
      priority:
        formData.prioritySimple === 'primary'
          ? 4
          : formData.prioritySimple === 'secondary'
            ? 3
            : 2,
      rationale: formData.rationale || '',
      linkedIssueIds: formData.linkedIssueIds,
    };

    addCompanyTarget?.(newTarget);
    resetForm();
  };

  const handleUpdate = () => {
    if (!resolvedLabel || !formData.base || !editingId) return;

    updateCompanyTarget?.(editingId, {
      label: resolvedLabel,
      unit: formData.unit || '',
      base: Number(formData.base) || 0,
      dueYear: formData.dueYear ? Number(formData.dueYear) : undefined,
      prioritySimple: formData.prioritySimple,
      priority:
        formData.prioritySimple === 'primary'
          ? 4
          : formData.prioritySimple === 'secondary'
            ? 3
            : 2,
      rationale: formData.rationale || '',
      linkedIssueIds: formData.linkedIssueIds,
    });

    resetForm();
  };

  const handleEdit = (ct: any) => {
    const presetHit = (NS_LABEL_PRESETS as readonly string[]).includes((ct.label ?? '') as any);

    setFormData({
      labelPreset: presetHit ? (ct.label ?? '売上') : 'その他',
      labelOther: presetHit ? '' : String(ct.label ?? ''),
      unit: editableUnitOf(ct.unit),
      base: String(ct.base ?? ''),
      dueYear: ct.dueYear !== undefined ? String(ct.dueYear) : '',
      prioritySimple: (ct.prioritySimple as PrioritySimple) || 'reference',
      rationale: ct.rationale || '',
      linkedIssueIds: ct.linkedIssueIds || [],
    });

    setEditingId(ct.id);
    setIsAddingNew(false);
  };

  const handleDelete = (id: string) => {
    removeCompanyTarget?.(id);
  };

  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-6">
      <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200 mb-4">🏁 業績目標</h3>

      {/* 既存目標表示 */}
      <div data-ai-target="stage2.targets" className="space-y-3 max-h-[500px] overflow-auto mb-6">
        {companyTargets.length === 0 && !isAddingNew && !editingId && (
          <p className="text-sm text-gray-600 xl:dark:text-gray-400">業績目標はまだ設定されていません</p>
        )}

        {companyTargets.map((ct: any, idx: number) => {
          const ctId = ct?.id && typeof ct.id === 'string' ? ct.id : `ct-${idx}-${ct?.label ?? 'no-label'}`;
          return (
            <div
              key={ctId}
              data-ai-target={`stage2.target.${ctId}`}
              className="rounded-xl border border-zinc-200 bg-white p-4"
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="font-medium text-gray-800 xl:dark:text-gray-100">
                    {ct.label}
                    <span className="ml-2 inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-[12px] font-medium text-zinc-700">
                      {priorityLabel(ct.prioritySimple)}
                    </span>
                  </div>

                  <div className="text-xs text-gray-600 xl:dark:text-gray-400 mt-1">
                    {ct.unit && `単位: ${ct.unit}`}
                    {ct.dueYear && ` | 目標年: ${ct.dueYear}`}
                  </div>

                  <div className="text-xs text-gray-600 xl:dark:text-gray-400 mt-1">目標値: {ct.base}</div>

                  {ct.rationale && (
                    <div className="mt-2 rounded-lg bg-zinc-50 p-2 text-[13px] text-zinc-700">
                      {ct.rationale}
                    </div>
                  )}

                  {ct.linkedIssueIds?.length > 0 && (
                    <div className="text-xs text-blue-600 xl:dark:text-blue-400 mt-2">関連論点: {ct.linkedIssueIds.length}件</div>
                  )}
                </div>

                <div className="ml-2 flex gap-1">
                  <button
                    type="button"
                    onClick={() => handleEdit(ct)}
                    className="rounded-lg bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-soft/70"
                  >
                    編集
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(ct.id)}
                    className="rounded-lg px-2 py-1 text-[13px] text-danger hover:bg-danger-soft"
                  >
                    削除
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 追加/編集フォーム */}
      {(isAddingNew || editingId) && (
        <div className="border-t border-zinc-200 pt-6 mb-6">
          <h4 className="text-sm font-semibold text-gray-800 xl:dark:text-gray-200 mb-4">{editingId ? '編集' : '新規追加'}</h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 gap-4 mb-4">
            <div>
              <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">
                ラベル <span className="text-red-500">*</span>
              </label>
              <select
                value={formData.labelPreset}
                onChange={(e) => setFormData({ ...formData, labelPreset: e.target.value })}
                className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              >
                {NS_LABEL_PRESETS.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
                <option value="その他">その他（自由入力）</option>
              </select>

              {formData.labelPreset === 'その他' && (
                <input
                  type="text"
                  value={formData.labelOther}
                  onChange={(e) => setFormData({ ...formData, labelOther: e.target.value })}
                  className="w-full mt-2 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
                  placeholder="例）受注残、製造原価率 など"
                />
              )}
            </div>

            <div>
              <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">単位</label>
              <select
                value={formData.unit}
                onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
                className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              >
                {NS_UNIT_PRESETS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
                {!isPresetUnit(formData.unit) && (
                  <option value={formData.unit}>
                    {formData.unit ? `${formData.unit}（未対応の単位）` : '未設定（選択してください）'}
                  </option>
                )}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">
                目標値 <span className="text-red-500">*</span>
              </label>
              <input
                type="number"
                value={formData.base}
                onChange={(e) => setFormData({ ...formData, base: e.target.value })}
                className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">目標年</label>
              <input
                type="number"
                value={formData.dueYear}
                onChange={(e) => setFormData({ ...formData, dueYear: e.target.value })}
                className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">重要度（任意）</label>
              <select
                value={formData.prioritySimple}
                onChange={(e) => setFormData({ ...formData, prioritySimple: e.target.value as PrioritySimple })}
                className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              >
                <option value="primary">主KPI</option>
                <option value="secondary">副KPI</option>
                <option value="reference">参考</option>
              </select>
            </div>
          </div>

          <div className="mb-4">
            <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">根拠・説明（任意）</label>
            <AutoResizeTextarea
              value={formData.rationale}
              onChange={(e) => setFormData({ ...formData, rationale: e.target.value })}
              className="w-full mt-1 px-3 py-2 text-sm rounded-lg border border-gray-300 xl:dark:border-gray-600 bg-white/70 xl:dark:bg-white/5"
              placeholder="この業績目標を設定した理由"
              minRows={3}
              maxRows={12}
            />
          </div>

          <div className="mb-4">
            <label className="text-xs font-medium text-gray-600 xl:dark:text-gray-400">関連論点（複数選択可）</label>
            <div className="grid grid-cols-2 gap-2 mt-2 max-h-[150px] overflow-auto bg-white/30 xl:dark:bg-white/5 p-3 rounded-lg">
              {issueBlocks.map((issue: any, idx: number) => {
                const rawId = issue?.id;
                const issueId =
                  typeof rawId === 'string' && rawId.trim().length > 0
                    ? rawId
                    : `issue-${idx}-${(issue?.title ?? 'no-title').replace(/\s+/g, '-')}`;

                return (
                  <label key={issueId} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={formData.linkedIssueIds.includes(issueId)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setFormData((prev) => ({
                          ...prev,
                          linkedIssueIds: checked
                            ? Array.from(new Set([...prev.linkedIssueIds, issueId]))
                            : prev.linkedIssueIds.filter((x) => x !== issueId),
                        }));
                      }}
                      className="rounded"
                    />
                    <span className="text-gray-700 xl:dark:text-gray-300 truncate">{issue?.title || `（無題の論点 ${idx}）`}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex gap-2 justify-end">
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-2 text-sm rounded-lg bg-gray-200 xl:dark:bg-gray-700 text-gray-800 xl:dark:text-gray-200 hover:bg-gray-300 xl:dark:hover:bg-gray-600"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={editingId ? handleUpdate : handleAdd}
              className="h-10 rounded-xl bg-accent-action px-4 text-[15px] font-medium text-white transition-colors hover:bg-accent-hover"
            >
              {editingId ? '更新' : '追加'}
            </button>
          </div>
        </div>
      )}

      {!isAddingNew && !editingId && (
        <button
          type="button"
          onClick={() => setIsAddingNew(true)}
          className="h-10 w-full rounded-xl border border-dashed border-zinc-300 px-4 text-[15px] font-medium text-accent-ink transition-colors hover:bg-accent-soft"
        >
          + 新規メトリクスを追加
        </button>
      )}
    </div>
  );
}
/* ===================================================
 * SWOTセクション
 * =================================================== */
function SWOTSection({ showExternal = true }: { showExternal?: boolean } = {}) {
  const setSWOT = useStrategyStore((s: StrategyState) => s.setSWOT);
  const strength = useStrategyStore((s: StrategyState) => s.strength ?? '');
  const weakness = useStrategyStore((s: StrategyState) => s.weakness ?? '');
  const opportunity = useStrategyStore((s: StrategyState) => s.opportunity ?? '');
  const threat = useStrategyStore((s: StrategyState) => s.threat ?? '');
  const inputSaved = useStage2InputSaved();
  useConsultFocus('stage2-swot', buildSwotConsultFocus({ strength, weakness, opportunity, threat, saved: inputSaved }));

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200 mb-4">SWOT分析</h3>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <GlassCard title="Strength（強み）" hint="自社の競争優位性">
          <AutoResizeTextarea
            className="min-h-[120px] w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-[15px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none focus:ring-4 focus:ring-accent/20"
            data-ai-target="stage2.swot.strength"
            value={strength}
            onChange={(e) => setSWOT({ strength: e.target.value })}
            placeholder="例：高度な技術力／顧客との信頼関係"
            minRows={4}
            maxRows={30}
          />
        </GlassCard>

        <GlassCard title="Weakness（弱み）" hint="改善が必要な領域">
          <AutoResizeTextarea
            className="min-h-[120px] w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-[15px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none focus:ring-4 focus:ring-accent/20"
            data-ai-target="stage2.swot.weakness"
            value={weakness}
            onChange={(e) => setSWOT({ weakness: e.target.value })}
            placeholder="例：人材不足／情報発信の弱さ"
            minRows={4}
            maxRows={30}
          />
        </GlassCard>

        {showExternal && <GlassCard title="Opportunity（機会）" hint="外部環境の追い風">
          <AutoResizeTextarea
            className="min-h-[120px] w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-[15px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none focus:ring-4 focus:ring-accent/20"
            data-ai-target="stage2.swot.opportunity"
            value={opportunity}
            onChange={(e) => setSWOT({ opportunity: e.target.value })}
            placeholder="例：市場拡大／規制緩和"
            minRows={4}
            maxRows={30}
          />
        </GlassCard>}

        {showExternal && <GlassCard title="Threat（脅威）" hint="外部環境のリスク">
          <AutoResizeTextarea
            className="min-h-[120px] w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-[15px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none focus:ring-4 focus:ring-accent/20"
            data-ai-target="stage2.swot.threat"
            value={threat}
            onChange={(e) => setSWOT({ threat: e.target.value })}
            placeholder="例：価格競争の激化／景気悪化"
            minRows={4}
            maxRows={30}
          />
        </GlassCard>}
      </div>
    </div>
  );
}

/* ===================================================
 * たたき台（Draft）プレビュー：全文＋スクロール
 * =================================================== */

function stripIssueSummaryFromDisplay(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(/論点サマリ[ー]?\s*[:：][\s\S]*?(?=\n\s*(?:これら|現在|私たち|当社|我々|第[二三四2-4]章|$))/g, '')
    .replace(/^\s*(?:論点\s*[（(]STAGE1分析より[）)]|最大5件表示)\s*\n?/gm, '')
    .replace(/^\s*[-・]?\s*論点\d+[:：].*$/gm, '')
    .replace(/^\s*\d+\.\s*[^\n]*(?:論点|成長投資|市場評価|価値創造)[^\n]*\n(?:[^\n]*\n){0,3}/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function DraftFieldView({ field }: { field: DraftField }) {
  const body = (
    <>
      {field.text && <p className="whitespace-pre-wrap break-words leading-7">{field.text}</p>}
      {field.items.length > 0 && (
        <ul className="mt-1 list-disc space-y-1 pl-5 leading-7">
          {field.items.map((item, idx) => (
            <li key={idx} className="whitespace-pre-wrap break-words">{item}</li>
          ))}
        </ul>
      )}
    </>
  );

  if (field.label === '経営判断') {
    return (
      <div className="rounded-lg border border-zinc-200 xl:dark:border-bluegray-deep/60 bg-bluegray-mist xl:dark:bg-bluegray-deep/15 px-4 py-3 text-sm text-gray-800 xl:dark:text-gray-200">
        <div className="mb-1 text-xs font-semibold text-bluegray-deep xl:dark:text-bluegray-light">{field.label}</div>
        {body}
      </div>
    );
  }

  if (field.label === '90日アクション') {
    return (
      <div className="rounded-lg bg-blue-50/70 xl:dark:bg-blue-950/20 px-4 py-3 text-sm text-gray-800 xl:dark:text-gray-200">
        <div className="mb-1 text-xs font-semibold text-blue-700 xl:dark:text-blue-300">{field.label}</div>
        {body}
      </div>
    );
  }

  return (
    <div className="text-sm leading-7 text-gray-700 xl:dark:text-gray-300">
      {field.label && <div className="mb-1 text-xs font-semibold text-gray-500 xl:dark:text-gray-400">{field.label}</div>}
      {body}
    </div>
  );
}

function StrategyChapterBody({ body }: { body: string }) {
  const parsed = parseStrategyChapter(body);
  if (parsed.patterns.length === 0) {
    return (
      <div className="whitespace-pre-wrap break-words text-sm leading-7 text-gray-700 xl:dark:text-gray-300">{body}</div>
    );
  }

  return (
    <div className="space-y-5">
      {parsed.preamble.length > 0 && (
        <div className="space-y-3">
          {parsed.preamble.map((field, idx) => (
            <DraftFieldView key={idx} field={field} />
          ))}
        </div>
      )}
      {parsed.patterns.map((pattern, idx) => (
        <div
          key={idx}
          className="space-y-3 rounded-xl border border-gray-200 xl:dark:border-gray-700 bg-white/80 xl:dark:bg-gray-900/30 p-4"
        >
          <div>
            <div className="text-[11px] font-semibold text-blue-600 xl:dark:text-blue-400">勝ち筋 {idx + 1}</div>
            <div className="mt-1 text-base font-semibold leading-snug text-gray-900 xl:dark:text-gray-100">{pattern.title}</div>
          </div>
          {pattern.fields.map((field, fieldIdx) => (
            <DraftFieldView key={fieldIdx} field={field} />
          ))}
        </div>
      ))}
    </div>
  );
}

function DraftStoryPanel({ storyDraft, issueBlocks }: { storyDraft: StoryChapter[]; issueBlocks: IssueBlock[] }) {
  const has = storyDraft && storyDraft.length > 0;
  if (!has) {
    return (
      <div className="rounded-2xl border border-dashed border-gray-300 xl:dark:border-gray-600 bg-gray-50/50 xl:dark:bg-gray-800/50 p-6 text-center">
        <h4 className="text-sm font-medium text-gray-600 xl:dark:text-gray-400 mb-1">4章ストーリー（未生成）</h4>
        <p className="text-xs text-gray-400 xl:dark:text-gray-500">「入力」タブで「たたき台を生成」を実行すると結果が表示されます</p>
      </div>
    );
  }

  const conclusion = extractStrategyConclusion(storyDraft);

  return (
    <div className="space-y-6 rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-5">
      <h3 className="text-lg font-semibold text-gray-900 xl:dark:text-gray-100">戦略のたたき台</h3>

      <div className="rounded-xl border border-blue-100 xl:dark:border-blue-900/50 bg-gradient-to-br from-blue-50 to-white xl:dark:from-blue-950/30 xl:dark:to-gray-900/20 p-4">
        <div className="mb-2 text-xs font-semibold text-blue-700 xl:dark:text-blue-300">戦略結論（仮説）</div>
        <p className="whitespace-pre-wrap break-words text-base font-semibold leading-relaxed text-gray-900 xl:dark:text-gray-100">
          {conclusion ?? '生成された内容を確認し、必要に応じて編集してください。'}
        </p>
      </div>

      <div className="space-y-3">
        {storyDraft.map((chapter, i) => (
          <details
            key={i}
            open
            className="group rounded-xl border border-gray-200 xl:dark:border-gray-700 bg-white/75 xl:dark:bg-gray-900/25 p-4"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
              <span className="text-sm font-semibold text-gray-900 xl:dark:text-gray-100">
                {DRAFT_CHAPTER_HEADINGS[i] ?? chapter.title}
              </span>
              <span className="shrink-0 rounded-full border border-gray-200 xl:dark:border-gray-700 px-2 py-1 text-[11px] text-gray-500 xl:dark:text-gray-400 group-open:hidden">開く</span>
              <span className="shrink-0 rounded-full border border-gray-200 xl:dark:border-gray-700 px-2 py-1 text-[11px] text-gray-500 xl:dark:text-gray-400 hidden group-open:inline">閉じる</span>
            </summary>

            <div className="mt-4 space-y-4">
              {i === 0 && issueBlocks && issueBlocks.length > 0 && (
                <div className="rounded-xl border border-gray-200 xl:dark:border-gray-700 bg-white/60 xl:dark:bg-white/5 p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-xs font-semibold text-gray-700 xl:dark:text-gray-300">論点（STAGE1分析より）</div>
                    <div className="text-[11px] text-gray-500 xl:dark:text-gray-400">最大5件表示</div>
                  </div>
                  <div className="space-y-2">
                    {issueBlocks.slice(0, 5).map((iss, idx) => (
                      <div key={(iss as any).id ?? idx} className="rounded-lg border border-gray-100 xl:dark:border-gray-800 bg-white/70 xl:dark:bg-gray-900/20 px-3 py-2">
                        <div className="text-xs font-medium text-gray-800 xl:dark:text-gray-200">{idx + 1}. {iss.title}</div>
                        {iss.description && (
                          <div className="mt-1 text-[12px] text-gray-600 xl:dark:text-gray-400 whitespace-pre-wrap break-words">
                            {iss.description}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {i === 1 ? (
                <StrategyChapterBody body={chapter.body} />
              ) : (
                <div className="whitespace-pre-wrap break-words text-sm leading-7 text-gray-700 xl:dark:text-gray-300">
                  {chapter.body}
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}

/* ===================================================
 * 経営戦略書の相談文脈（最終タブが表示されている間だけ登録する。描画は行わない）
 * =================================================== */
function StoryConsultFocus({ focus }: { focus: Omit<ConsultFocus, 'pathname'> | null }) {
  useConsultFocus('stage2-final-document', focus);
  return null;
}

/* ===================================================
 * 12問回答セクション（原型維持）
 * - 修正：必須表示を撤廃し、入力済み数表示へ
 * =================================================== */
function Questions12Section({
  answers12,
  onUpdateAnswer,
  disabled,
  companyName,
  industry,
  businessContent,
  customerSegment,
  strategyDataId,
  storyDraft,
}: {
  answers12: Stage2Answer[];
  onUpdateAnswer: (id: string, answer: string) => void;
  disabled?: boolean;
  companyName?: string;
  industry?: string;
  businessContent?: string;
  customerSegment?: string;
  strategyDataId?: string | null;
  /** 同じタブに表示しているたたき台（相談文脈の項目に使う） */
  storyDraft?: StoryChapter[];
}) {
  const [selectedId, setSelectedId] = useState<string>(TEMPLATE12[0].id);
  // AIが回答を反映したとき、その質問を選んで表示する
  const questionRevealAt = useAiHighlightStore((s) => s.at);
  const questionRevealId = useAiHighlightStore((s) => s.reveal?.questionId);
  useEffect(() => {
    if (questionRevealId && Date.now() - questionRevealAt < REVEAL_FRESH_MS) setSelectedId(questionRevealId);
  }, [questionRevealAt, questionRevealId]);

  // ★ 新規：深掘り関連のローカルstate
  const [deepDiveLoading, setDeepDiveLoading] = useState(false);
  const [deepDiveError, setDeepDiveError] = useState<string | null>(null);

  /* ★ TASK A-5: answers12 の配列ガード（万一でも .find() で落ちない） */
  const safeAnswers12 = Array.isArray(answers12) ? answers12 : [];

  const selectedQ = TEMPLATE12.find((q) => q.id === selectedId) || TEMPLATE12[0];
  const currentAnswer = safeAnswers12.find((a) => a.id === selectedId)?.answer ?? '';

  // ★ 新規：深掘り情報取得
  const currentDeepDive = safeAnswers12.find((a) => a.id === selectedId)?.deepDive;

  const answeredTotal = safeAnswers12.filter((a) => a.answer?.trim()).length;
  const inputSaved = useStage2InputSaved();
  useConsultFocus(
    'stage2-questions',
    buildQuestionsConsultFocus({
      question: { id: selectedQ.id, title: selectedQ.question, intent: selectedQ.reason },
      answer: currentAnswer,
      answeredCount: answeredTotal,
      total: TEMPLATE12.length,
      deepDive: currentDeepDive,
      storyDraft: storyDraft ?? [],
      saved: inputSaved,
    }),
  );

  // ★ 新規：strategyStore の updateAnswer12 を利用
  const updateAnswer12 = useStrategyStore((s: StrategyState) => (s as any).updateAnswer12 as (id: string, patch: Partial<Stage2Answer>) => void);

  // ★ 新規：AI深掘り生成ハンドラー
  const handleGenerateDeepDive = async () => {
    setDeepDiveLoading(true);
    setDeepDiveError(null);

    try {
      if (!strategyDataId) {
        setDeepDiveError('戦略IDが取得できません');
        return;
      }

      // ★ 軽量answers12データを構築（deepDive内部を除外、サイズ制限）
      const lightweightAnswers12 = safeAnswers12.map((a) => ({
        id: a.id,
        question: (getStage2QuestionById(a.id)?.question ?? a.question)?.substring(0, 80),
        answer: a.answer?.substring(0, 200),
      }));

      const result = await aiFetchJson<{
        question: string;
        rationale?: string;
      }>({ kind: 'stage2.deepdive', label: '6問の内容を深掘る質問を考えています…' }, '/api/stage2/deep-dive', {
        method: 'POST',
        json: {
          questionId: selectedId,
          originalQuestion: selectedQ.question,
          originalAnswer: currentAnswer,
          strategyDataId,
          companyName,
          industry,
          businessContent,
          customerSegment,
          answers12: lightweightAnswers12,
        },
      });

      if (!result) {
        setDeepDiveError('AI生成に失敗しました');
        return;
      }

      updateAnswer12(selectedId, {
        deepDive: {
          question: result.question,
          rationale: result.rationale,
          generatedAt: new Date().toISOString(),
          sourceAnswerSnapshot: currentAnswer,
        },
      });

      setDeepDiveError(null);
    } catch (err: any) {
      console.error('[Questions12Section] deepDive generation failed:', err);
      setDeepDiveError(
        err instanceof Error ? err.message : 'エラーが発生しました'
      );
    } finally {
      setDeepDiveLoading(false);
    }
  };

  // ★ 新規：深掘り回答の保存ハンドラー
  const handleUpdateDeepDiveAnswer = (answer: string) => {
    if (!currentDeepDive) return;

    updateAnswer12(selectedId, {
      deepDive: {
        ...currentDeepDive,
        answer,
      },
    });
  };

  // ★ Version 1.1: deepDive状態判定ヘルパー
  const getDeepDiveState = (deepDive?: Stage2DeepDive): 'unanswered' | 'answered_unreflected' | 'reflected' | 'none' => {
    if (!deepDive) return 'none';
    if (!deepDive.question) return 'none';
    if (!deepDive.answer?.trim()) return 'unanswered';
    if (deepDive.appliedAnswer?.trim() === deepDive.answer.trim()) return 'reflected';
    return 'answered_unreflected';
  };

  // ★ Version 1.1: 全回答の未反映件数を計算
  const countUnreflectedDeepDives = (): number => {
    return safeAnswers12.filter(
      (a) => a.deepDive?.answer?.trim() && a.deepDive.appliedAnswer?.trim() !== a.deepDive.answer.trim()
    ).length;
  };

  const deepDiveState = getDeepDiveState(currentDeepDive);
  const unreflectedCount = countUnreflectedDeepDives();

  // ★ Version 1.1: 元回答が変更されたかチェック
  const isSourceAnswerChanged =
    currentDeepDive?.sourceAnswerSnapshot &&
    currentDeepDive.sourceAnswerSnapshot !== currentAnswer &&
    deepDiveState !== 'reflected';

  // ★ Version 1.1: 元回答へ反映するハンドラー
  const handleApplyDeepDiveToAnswer = () => {
    const selectedAnswer = safeAnswers12.find((a) => a.id === selectedId);
    if (!selectedAnswer) return;
    const patch = buildDeepDiveApplyPatch(selectedAnswer);
    if (patch) updateAnswer12(selectedId, patch);
  };

  // ★ Version 1.1: 別の問いを出す
  const handleReGenerateDeepDive = async () => {
    setDeepDiveLoading(true);
    setDeepDiveError(null);

    try {
      if (!strategyDataId) {
        setDeepDiveError('戦略IDが取得できません');
        return;
      }

      const lightweightAnswers12 = safeAnswers12.map((a) => ({
        id: a.id,
        question: (getStage2QuestionById(a.id)?.question ?? a.question)?.substring(0, 80),
        answer: a.answer?.substring(0, 200),
      }));

      const result = await aiFetchJson<{
        question: string;
        rationale?: string;
      }>({ kind: 'stage2.deepdive', label: '6問の内容を深掘る質問を考えています…' }, '/api/stage2/deep-dive', {
        method: 'POST',
        json: {
          questionId: selectedId,
          originalQuestion: selectedQ.question,
          originalAnswer: currentAnswer,
          strategyDataId,
          companyName,
          industry,
          businessContent,
          customerSegment,
          answers12: lightweightAnswers12,
        },
      });

      if (!result) {
        setDeepDiveError('AI生成に失敗しました');
        return;
      }

      updateAnswer12(selectedId, {
        deepDive: {
          question: result.question,
          rationale: result.rationale,
          generatedAt: new Date().toISOString(),
          sourceAnswerSnapshot: currentAnswer,
        },
      });

      setDeepDiveError(null);
    } catch (err: any) {
      console.error('[Questions12Section] deepDive re-generation failed:', err);
      setDeepDiveError(
        err instanceof Error ? err.message : 'エラーが発生しました'
      );
    } finally {
      setDeepDiveLoading(false);
    }
  };

  const groupedQuestions = useMemo(() => {
    return TEMPLATE12.reduce<Record<number, typeof TEMPLATE12>>((acc, q) => {
      if (!acc[q.chapter]) acc[q.chapter] = [];
      acc[q.chapter].push(q);
      return acc;
    }, {});
  }, []);

  return (
    <div className="rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200">12のディスカッションテーマ</h3>
        <span className="text-sm text-gray-500 xl:dark:text-gray-400">
          入力済み: {answeredTotal}/{TEMPLATE12.length}
        </span>
      </div>

      {/* ★ Version 1.1: 未反映件数表示 */}
      {unreflectedCount > 0 && (
        <div className="mb-4 p-3 bg-amber-50 xl:dark:bg-amber-900/20 border border-amber-200 xl:dark:border-amber-800 rounded-lg text-sm text-amber-700 xl:dark:text-amber-400">
          AI深掘り：{unreflectedCount}件の回答が元の回答に未反映です
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* 左: 質問リスト */}
        <div className="lg:col-span-4 space-y-3">
          <div className="max-h-[520px] overflow-auto pr-2 space-y-3">
            {Object.entries(groupedQuestions).map(([chapterIdx, questions]) => (
              <div key={chapterIdx} className="space-y-1">
                <div className="text-xs font-medium text-gray-500 xl:dark:text-gray-400 px-2">
                  {CHAPTER_LABELS[Number(chapterIdx)]}
                </div>

                {questions.map((q, idx) => {
                  const answer = safeAnswers12.find((a) => a.id === q.id);
                  const isAnswered = !!answer?.answer?.trim();
                  const isSelected = selectedId === q.id;
                  const ddState = getDeepDiveState(answer?.deepDive);

                  return (
                    <button
                      key={q.id}
                      data-ai-target={`stage2.question.${q.id}`}
                      onClick={() => setSelectedId(q.id)}
                      className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                        isSelected
                          ? 'bg-blue-100 xl:dark:bg-blue-900/40 border border-blue-300 xl:dark:border-blue-700'
                          : 'bg-gray-50 xl:dark:bg-gray-800/50 hover:bg-gray-100 xl:dark:hover:bg-gray-800'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-5 h-5 flex items-center justify-center rounded-full text-xs ${
                            isAnswered ? 'bg-success text-white' : 'bg-gray-200 xl:dark:bg-gray-700 text-gray-500'
                          }`}
                        >
                          {isAnswered ? '✓' : idx + 1}
                        </span>

                        <span className="flex-1 text-gray-700 xl:dark:text-gray-300 break-words">{q.question}</span>

                        {/* ★ Version 1.1: deepDive状態badge */}
                        {ddState === 'unanswered' && (
                          <span className="text-xs px-2 py-0.5 rounded bg-blue-100 xl:dark:bg-blue-900/40 text-blue-700 xl:dark:text-blue-300 whitespace-nowrap">
                            AI問い
                          </span>
                        )}
                        {ddState === 'answered_unreflected' && (
                          <span className="text-xs px-2 py-0.5 rounded bg-amber-100 xl:dark:bg-amber-900/40 text-amber-700 xl:dark:text-amber-300 whitespace-nowrap">
                            AI未反映
                          </span>
                        )}
                        {ddState === 'reflected' && (
                          <span className="text-xs px-2 py-0.5 rounded bg-success-soft xl:dark:bg-success/30 text-success xl:dark:text-accent-soft whitespace-nowrap">
                            AI反映済
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* 右: 選択中の質問と回答入力 */}
        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-xl border border-gray-200 xl:dark:border-gray-700 bg-white/50 xl:dark:bg-white/5 p-4">
            <div className="flex items-start gap-2 mb-2">
              <span className="text-xs text-gray-500 xl:dark:text-gray-400">{CHAPTER_LABELS[selectedQ.chapter]}</span>
            </div>
            <h4 className="text-base font-medium text-gray-800 xl:dark:text-gray-200 mb-2">{selectedQ.question}</h4>
            <p className="text-sm text-gray-500 xl:dark:text-gray-400">💡 {selectedQ.reason}</p>
          </div>

          {STAGE2_MULTI_BUSINESS_HINT_IDS.has(selectedId) && (
            <p className="text-xs text-gray-500 xl:dark:text-gray-400">{STAGE2_MULTI_BUSINESS_HINT}</p>
          )}

          <AutoResizeTextarea
            value={currentAnswer}
            onChange={(e) => onUpdateAnswer(selectedId, e.target.value)}
            disabled={disabled}
            placeholder="この質問に対するあなたの考えを記入してください（未回答でも経営戦略は生成できます）..."
            className="w-full rounded-xl border border-gray-200 xl:dark:border-gray-700 bg-white/70 xl:dark:bg-white/5 px-4 py-3 text-sm text-gray-800 xl:dark:text-gray-200 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
            minRows={4}
            maxRows={18}
          />

          <div className="flex items-center justify-between text-xs text-gray-500">
            <span>{currentAnswer.length} 文字</span>
            {currentAnswer.trim() && <span className="text-success xl:dark:text-accent-soft">✓ 入力済み</span>}
          </div>

          {/* ★ 新規：深掘りボタン（対象4問のみ、一度きり生成） */}
          {DEEP_DIVE_TARGET_IDS.has(selectedId) &&
            currentAnswer.trim() &&
            !disabled &&
            !currentDeepDive && (
            <button
              onClick={handleGenerateDeepDive}
              disabled={deepDiveLoading}
              className="w-full rounded-xl bg-accent-action px-4 py-2 font-semibold text-white hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {deepDiveLoading ? '生成中...' : 'AIともう一段掘り下げる'}
            </button>
          )}

          {deepDiveError && (
            <div className="p-3 bg-red-50 xl:dark:bg-red-900/20 border border-red-200 xl:dark:border-red-800 rounded-lg text-sm text-red-700 xl:dark:text-red-400">
              {deepDiveError}
            </div>
          )}

          {/* ★ Version 1.1：深掘りカード */}
          {currentDeepDive && (
            <div className="rounded-lg border border-blue-200 xl:dark:border-blue-800 bg-blue-50 xl:dark:bg-blue-900/20 p-4 space-y-4">
              {/* タイトル */}
              <div className="text-xs font-semibold text-blue-700 xl:dark:text-blue-300 uppercase tracking-wide">
                AIが見つけた重要論点
              </div>

              {/* 1. 追加質問（最も目立たせる） */}
              <div className="bg-white xl:dark:bg-white/5 rounded-lg p-3 border border-blue-300 xl:dark:border-blue-600">
                <p className="text-base font-medium text-gray-800 xl:dark:text-gray-100">
                  {currentDeepDive.question}
                </p>
              </div>

              {/* 2. なぜこの問いを考えるか（補足情報） */}
              {currentDeepDive.rationale && (
                <div className="text-xs text-gray-600 xl:dark:text-gray-400 italic">
                  💡 {currentDeepDive.rationale}
                </div>
              )}

              {/* 元の回答が変更されたことの警告 */}
              {isSourceAnswerChanged && (
                <div className="text-xs text-amber-700 xl:dark:text-amber-400 bg-amber-50 xl:dark:bg-amber-900/20 p-2 rounded border border-amber-200 xl:dark:border-amber-800">
                  元の回答が変更されています。AIの問いは変更前の回答をもとに生成されています。
                </div>
              )}

              {/* 3. 回答入力欄 */}
              <AutoResizeTextarea
                value={currentDeepDive.answer ?? ''}
                onChange={(e) => handleUpdateDeepDiveAnswer(e.target.value)}
                disabled={disabled}
                placeholder="この追加質問に対するあなたの考えを記入してください..."
                className="w-full rounded-lg border border-blue-300 xl:dark:border-blue-600 bg-white xl:dark:bg-white/5 px-3 py-2 text-sm text-gray-800 xl:dark:text-gray-200 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                minRows={3}
                maxRows={10}
              />

              {/* 4. 状態表示と文字数 */}
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-500 xl:dark:text-gray-400">
                  {currentDeepDive.answer ? `${currentDeepDive.answer.length} 文字` : '未回答'}
                </span>
                {deepDiveState === 'unanswered' && (
                  <span className="text-gray-500 xl:dark:text-gray-400">未回答</span>
                )}
                {deepDiveState === 'answered_unreflected' && (
                  <span className="text-amber-700 xl:dark:text-amber-400 font-medium">
                    回答済み・元の回答には未反映
                  </span>
                )}
                {deepDiveState === 'reflected' && (
                  <span className="text-success xl:dark:text-accent-soft font-medium">
                    ✓ 元の回答に反映済み
                  </span>
                )}
              </div>

              {/* 5. ボタン */}
              <div className="flex gap-2 pt-2">
                {/* 反映ボタン */}
                {deepDiveState === 'answered_unreflected' && (
                  <button
                    onClick={handleApplyDeepDiveToAnswer}
                    disabled={disabled}
                    className="flex-1 rounded-xl bg-accent-action px-4 py-2 font-semibold text-white hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    元の回答に反映する
                  </button>
                )}
                {deepDiveState === 'reflected' && (
                  <button
                    disabled={true}
                    className="flex-1 px-4 py-2 bg-success-soft xl:dark:bg-success/30 text-success xl:dark:text-accent-soft font-medium rounded-lg cursor-not-allowed"
                  >
                    ✓ 元の回答に反映済み
                  </button>
                )}

                {/* 別の問いボタン（回答がない場合のみ） */}
                {deepDiveState === 'unanswered' && (
                  <button
                    onClick={handleReGenerateDeepDive}
                    disabled={deepDiveLoading || disabled}
                    className="rounded-xl border border-accent-action/40 bg-white px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    別の問いを出す
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ===================================================
 * メイン
 * =================================================== */
function Stage2PageContent({ readOnly = false, disabled = false }: { readOnly?: boolean; disabled?: boolean } = {}) {
  const router = useRouter();

  // ★ STAGE2 プレビュー画面への遷移
  const handleOpenStrategy = () => {
    router.push('/report/stage2-strategy');
  };

  // Store / User
  const storeIssues = useStrategyStore((s: StrategyState) => s.stage1Issues);
  const storeValueAnalysis = useStrategyStore((s: StrategyState) => s.valueAnalysis);
  const setStage1Issues = useStrategyStore((s: StrategyState) => s.setStage1Issues);

  const thought = useStrategyStore((s: StrategyState) => s.thought ?? '');
  const mission = useStrategyStore((s: StrategyState) => s.mission ?? '');
  const vision = useStrategyStore((s: StrategyState) => s.vision ?? '');
  const value = useStrategyStore((s: StrategyState) => s.value ?? '');

  // ★ 追加：Stage2Page内でもceoIntentを参照できるようにする（ReferenceError対策）
  const ceoIntent = useStrategyStore((s: StrategyState) => s.ceoIntent ?? '');

  const strength = useStrategyStore((s: StrategyState) => s.strength ?? '');
  const weakness = useStrategyStore((s: StrategyState) => s.weakness ?? '');
  const opportunity = useStrategyStore((s: StrategyState) => s.opportunity ?? '');
  const threat = useStrategyStore((s: StrategyState) => s.threat ?? '');

  const industry = useStrategyStore((s: StrategyState) => s.industry ?? '');
  const headquartersLocation = useStrategyStore((s: StrategyState) => s.location ?? '');
  const employees = useStrategyStore((s: StrategyState) => s.employees ?? '');
  const businessContent = useStrategyStore((s: StrategyState) => s.businessContent ?? '');
  const businessSegments = useStrategyStore((s: StrategyState) => s.businessSegments ?? []); // ★ STAGE1で定義されたセグメント情報
  const segmentPL = useStrategyStore((s: StrategyState) => (s as any).segmentPL ?? {}); // ★ STAGE1で定義された事業別P/L
  const businessPortfolio = useStrategyStore((s: StrategyState) => (s as any).businessPortfolio ?? null); // ★ 現在の事業ポートフォリオ（型揺れ許容）
  const customerSegment = useStrategyStore((s: StrategyState) => s.customerSegment ?? ''); // ★ 顧客セグメント（deep-dive用）

  const companyId = useUserStore((s) => s.companyId);
  const userId = useUserStore((s) => s.user?.id);
  const hydrated = useStrategyStore((s: StrategyState) => s.hydrated);
  const strategyId = useStrategyStore((s: StrategyState) => s.strategyId);

  /* ★ TASK A-1: answers12 をArrayガード付きで統一 */
  // ★ 参照安定化：EMPTY_ARR を使って無限ループ防止
  const answers12 = useStrategyStore((s: StrategyState) => {
    const v = (s as any).answers12;
    return Array.isArray(v) ? v : EMPTY_ARR;
  });
  const setAnswers12 = useStrategyStore(
    (s: StrategyState) => (s as any).setAnswers12 as (a: Stage2Answer[]) => void
  );

  // finalStory store連携
  /* ★ TASK 16: Store 一本化（local state 廃止） */
  // STAGE2 値を store から取得
  // ★ 修正：安定参照を使用してZustandメモ化バイパス防止
  const storyDraft = useStrategyStore((s: StrategyState) => s.storyDraft ?? EMPTY_STORY_DRAFT);
  const setStoryDraft = useStrategyStore((s: StrategyState) => s.setStoryDraft);
  const applyGeneratedStoryDraft = useStrategyStore((s: StrategyState) => s.applyGeneratedStoryDraft);

  const winPatternsCandidate = useStrategyStore((s: StrategyState) => (s as any).winPatternsCandidate ?? EMPTY_WIN_PATTERNS);
  const setWinPatternsCandidate = useStrategyStore((s: StrategyState) => (s as any).setWinPatternsCandidate as any);

  // ★ 参照安定化：EMPTY_ARR を使って無限ループ防止
  const companyTargets = useStrategyStore((s: StrategyState) => (s as any).companyTargets || EMPTY_ARR);
  const setCompanyTargets = useStrategyStore((s: StrategyState) => (s as any).setCompanyTargets as any);

  // ★ TASK A: 現状値取得（多段フォールバック：metricsSummary → financeSummary → financePL）
  // ★ 参照安定化：EMPTY_ARR を使って無限ループ防止
  const financePL = useStrategyStore((s: StrategyState) => s.financePL || EMPTY_ARR);
  const financeSummary = useStrategyStore((s: StrategyState) => (s as any).financeSummary || EMPTY_ARR);

  const finalStory = useStrategyStore((s: StrategyState) => s.finalStory ?? EMPTY_STORY_DRAFT);

  // finalStory 3状態 setter（北星・最終ストーリー編集用）
  const setFinalStoryDraft = useStrategyStore((s: StrategyState) => (s as any).setFinalStoryDraft);
  const setFinalStoryEdited = useStrategyStore((s: StrategyState) => (s as any).setFinalStoryEdited);
  const commitFinalStory = useStrategyStore((s: StrategyState) => (s as any).commitFinalStory);

  // 互換性維持
  const setStoreFinalStory = useStrategyStore((s: StrategyState) => s.setFinalStory);
  const setLocalFinalStory = setStoreFinalStory;

  /* ★ TASK A-1: answers12 を統一（line 772-773 と重複定義を廃止） */
  // answers12 は line 773 の setAnswers12 を使用
  // 重複定義を廃止（下記は削除したもの）
  // const answers12 = useStrategyStore((s: StrategyState) => (s as any).answers12 ?? EMPTY_ANSWERS12);
  // const setLocalAnswers12 = useStrategyStore((s: StrategyState) => (s as any).setAnswers12 as any);
  // 代わりに line 772 の storeAnswers12 を answers12 として使用する（下記で名前変更）

  // STAGE2：最終ストーリー3段階（読み取り+setter）
  const finalStoryDraftRaw = useStrategyStore((s: StrategyState) => s.finalStoryDraft);
  const finalStoryEditedRaw = useStrategyStore((s: StrategyState) => s.finalStoryEdited);
  const finalStoryFinalRaw = useStrategyStore((s: StrategyState) => s.finalStoryFinal);

  // STAGE2：補助セクション編集データ
  const stage2FinalDocumentEdits = useStrategyStore((s: StrategyState) => s.stage2FinalDocumentEdits);
  const setStage2FinalDocumentEdits = useStrategyStore((s: StrategyState) => (s as any).setStage2FinalDocumentEdits);
  // setFinalStoryDraft, setFinalStoryEdited, commitFinalStory は上記 796-798行で定義済み

  // SWOT suggestions store連携（Hooks Rule: top-level で呼ぶ）
  const swotSuggestions = useStrategyStore((s: StrategyState) => s.swotSuggestions);
  const addSwotCandidate = useStrategyStore((s: StrategyState) => s.addSwotCandidate);
  const editSwotCandidate = useStrategyStore((s: StrategyState) => s.editSwotCandidate);

  // ★ STEP10: 戦略書プレビュー用データ
  const companyName = useStrategyStore((s: StrategyState) => (s as any).companyName as string | undefined);
  const midtermStrategy = useStrategyStore((s: StrategyState) => s.midtermStrategy);

  // ★ AI生成Conclusion取得（readonly、API生成値）
  const stage2FinalGeneratedConclusion = useStrategyStore((s: StrategyState) => s.stage2FinalDocumentEdits?.generation ? undefined : s.stage2FinalGeneratedConclusion);

  // Local UI state
  const [loading, setLoading] = useState(true);
  const [issueBlocks, setIssueBlocks] = useState<IssueBlock[]>([]);
  const [metricsSummary, setMetricsSummary] = useState<MetricsSummary>({});
  const [dataSource, setDataSource] = useState<'store' | 'localStorage' | 'supabase' | 'none'>('none');
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Generating flags
  const [generating, setGenerating] = useState(false);
  const [generatingOT, setGeneratingOT] = useState(false);
  const [analyzingIssues, setAnalyzingIssues] = useState(false);
  const [issueAnalysisError, setIssueAnalysisError] = useState<string | null>(null);
  const issueAnalysisRunRef = useRef(0);
  const issueAnalysisInFlight = useRef(false);
  const [extendingOT, setExtendingOT] = useState(false);
  const [extendMessage, setExtendMessage] = useState<string | null>(null);
  const [extendError, setExtendError] = useState<string | null>(null);
  const extendInFlight = useRef(false);
  const otRequestInFlight = useRef(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generateOTError, setGenerateOTError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const externalScope = {
    companyId: useStrategyStore.getState().companyId,
    companyName,
    industry,
    location: headquartersLocation,
    customerSegment,
    businessContent,
    businessSegments,
    businessPortfolio,
  };
  const currentExternalFingerprint = externalAnalysisFingerprintOf(externalScope);
  const externalAnalysisCurrent = isExternalAnalysisCurrent(externalScope, swotSuggestions?.analysisScopeFingerprint);
  const currentIssueFingerprint = issueAnalysisFingerprintOf({
    strategyDataId: useStrategyStore.getState().strategyId, companyId: useStrategyStore.getState().companyId,
    externalScopeFingerprint: currentExternalFingerprint,
    ceoIntent: useStrategyStore.getState().ceoIntent ?? '',
    mvv: { thought: useStrategyStore.getState().thought ?? '', mission: useStrategyStore.getState().mission ?? '', vision: useStrategyStore.getState().vision ?? '', value: useStrategyStore.getState().value ?? '' },
    targets: companyTargets, finance: financePL, issueBlocks,
    business: { industry, businessContent, businessSegments }, portfolio: useStrategyStore.getState().businessPortfolio,
    swot: { strength: useStrategyStore.getState().strength ?? '', weakness: useStrategyStore.getState().weakness ?? '', opportunity: useStrategyStore.getState().opportunity ?? '', threat: useStrategyStore.getState().threat ?? '' },
    otAnalysis: { generatedAt: swotSuggestions?.generatedAt, opportunity: swotSuggestions?.opportunity, threat: swotSuggestions?.threat, insights: swotSuggestions?.insights, sources: swotSuggestions?.sources, evidence: swotSuggestions?.evidence, candidatePool: swotSuggestions?.candidatePool, selection: swotSuggestions?.selection, analysisScopeFingerprint: swotSuggestions?.analysisScopeFingerprint },
  });
  const issueAnalysisStale = Boolean(swotSuggestions?.issueAnalysis && swotSuggestions.issueAnalysis.inputFingerprint !== currentIssueFingerprint);
  const issueEdits = swotSuggestions?.issueEdits ?? {};
  const issueEditBases = swotSuggestions?.issueEditBases ?? {};
  const rawIssueRows = (swotSuggestions?.issueAnalysis?.issues ?? []).map((issue: any, index: number) => ({ ...issue, id: issue.id ?? `issue-${index + 1}` }));
  const displayedIssues = effectiveIssueRows(rawIssueRows, issueEdits, issueEditBases).sort((a, b) => Number(a.priority ?? 99) - Number(b.priority ?? 99));
  const confirmedPLYears = useStrategyStore((s: StrategyState) => s.financeUnitConfirmed?.pl);
  const swotSuggestionsForStrategy = (() => {
    if (!swotSuggestions) return undefined;
    let current: any = swotSuggestions;
    if (!externalAnalysisCurrent) {
      current = { ...current, opportunity: undefined, threat: undefined, insights: undefined, sources: undefined, evidence: undefined, generatedAt: undefined, candidatePool: undefined, selection: undefined, analysisScopeFingerprint: undefined };
    }
    if (issueAnalysisStale) current = { ...current, issueAnalysis: undefined, issueEdits: undefined };
    return withoutCandidateState(current);
  })();
  const updateIssueEdit = (issue: any, field: 'title' | 'content', value: string) => {
    const base = issueEditBases[issue.id] ?? rawIssueRows.find((row: any) => row.id === issue.id) ?? issue;
    useStrategyStore.getState().setSwotSuggestions({
      ...swotSuggestions,
      issueEdits: { ...issueEdits, [issue.id]: { ...issueEdits[issue.id], [field]: value } },
      issueEditBases: { ...issueEditBases, [issue.id]: base },
    });
  };

  // Final
  const [selectedWinPatternId] = useState<string | null>(null);
  const [editingStory, setEditingStory] = useState<StoryChapter[]>([]);
  const [generatingFinal, setGeneratingFinal] = useState(false);
  const [generateFinalError, setGenerateFinalError] = useState<string | null>(null);
  // ★ 最終ストーリーの表示モード：デフォルトは経営層向けドキュメント表示。編集はトグルで切替
  const [storyEditMode, setStoryEditMode] = useState(false);
  // 相談文脈用：編集モードで最後に編集した対象（章・結論）
  const [lastEditedDoc, setLastEditedDoc] = useState<StoryEditTarget>(null);
  const inputSaved = useStage2InputSaved();

  // ★ STAGE2補助セクション編集中の値（store から初期化、編集中はこちらで管理）
  const [editingDocumentEdits, setEditingDocumentEdits] = useState<Stage2FinalDocumentEdits | undefined>(
    stage2FinalDocumentEdits
  );

  // ★ editingDocumentEdits の同期：store 値が復元されたら editingDocumentEdits も更新
  useEffect(() => {
    if (!storyEditMode) {
      setEditingDocumentEdits(stage2FinalDocumentEdits);
    }
  }, [stage2FinalDocumentEdits, storyEditMode]);

  // ★ STAGE2確定＆STAGE3引き渡し状態
  const [committingFinalStory, setCommittingFinalStory] = useState(false);
  const [committingStatus, setCommittingStatus] = useState<string | null>(null);
  const [commitFinalStoryError, setCommitFinalStoryError] = useState<string | null>(null);
  const [commitStage3Failed, setCommitStage3Failed] = useState(false);
  const [commitSuccessful, setCommitSuccessful] = useState(false);

  const financialTargets = useMemo(() => pickFinancialTargets(companyTargets), [companyTargets]);
  const documentSwotData = useMemo(
    () => ({
      strengths: strength ? [strength] : [],
      weaknesses: weakness ? [weakness] : [],
      opportunities: opportunity ? [opportunity] : [],
      threats: threat ? [threat] : [],
    }),
    [strength, weakness, opportunity, threat],
  );
  const documentEditsForView = storyEditMode ? editingDocumentEdits ?? stage2FinalDocumentEdits : stage2FinalDocumentEdits;
  const pendingPlan = !!stage2FinalDocumentEdits?.generation?.pending;
  const midtermView = useMemo(
    () => mergeMidtermStrategyIntoDocumentEdits(documentEditsForView, midtermStrategy)?.midtermStrategy,
    [documentEditsForView, midtermStrategy],
  );
  const unconfirmedChanges = findUnconfirmedChanges({
    finalStoryFinal: finalStoryFinalRaw,
    finalStoryEdited: finalStoryEditedRaw,
    edits: stage2FinalDocumentEdits,
    midtermStrategy,
    aiGeneratedConclusion: stage2FinalGeneratedConclusion,
  });
  const hasUnconfirmedChanges =
    unconfirmedChanges.chapters ||
    unconfirmedChanges.document ||
    unconfirmedChanges.midtermStrategy ||
    hasUnconfirmedRegeneratedDraft(finalStoryFinalRaw, stage2FinalDocumentEdits);
  const stage3Bridge = useStrategyStore((s: any) => s.stage3_strategy_bridge);
  const midtermCandidates = useMemo(
    () => buildMidtermCandidates(hasUnconfirmedChanges ? undefined : stage3Bridge, midtermView),
    [hasUnconfirmedChanges, stage3Bridge, midtermView],
  );
  const documentIssues = useMemo(
    () =>
      runDocumentChecks({
        chapters: editingStory,
        conclusion: resolveConclusion(documentEditsForView?.conclusion, stage2FinalGeneratedConclusion),
        midtermStrategy: midtermView,
        companyTargets,
      }),
    [editingStory, documentEditsForView, stage2FinalGeneratedConclusion, midtermView, companyTargets],
  );

  // ★ TASK A-2: Final タブの表示モード（auto / draft / edited / final）
  const autoPilotHandoff = finalStoryFinalRaw?.length && isSameStoryChapters(finalStoryFinalRaw, finalStoryDraftRaw ?? [])
    ? undefined : stage2FinalDocumentEdits?.autoPilot?.handoff;
  const [storyViewMode, setStoryViewMode] = useState<'auto' | 'draft' | 'edited' | 'final'>('auto');

  // 表示対象の章を決定する関数
  const pickStory = (): StoryChapter[] => {
    if (storyViewMode === 'draft') return finalStoryDraftRaw || EMPTY_ARR;
    if (storyViewMode === 'edited') return finalStoryEditedRaw || EMPTY_ARR;
    if (storyViewMode === 'final') return finalStoryFinalRaw || EMPTY_ARR;
    if (autoPilotHandoff && finalStoryDraftRaw?.length) return finalStoryEditedRaw?.length ? finalStoryEditedRaw : finalStoryDraftRaw;

    // auto：確定版を優先。確定後の未確定の本文編集があれば、それを表示し再確定の対象にする
    const auto = pickDisplayedStory(
      { finalStoryFinal: finalStoryFinalRaw, finalStoryEdited: finalStoryEditedRaw, finalStoryDraft: finalStoryDraftRaw },
      unconfirmedChanges,
    );
    return auto.length > 0 ? auto : EMPTY_ARR;
  };

  const displayingStory = pickStory();


  // Active tab
  const [activeTab, setActiveTab] = useState<TabId>('input');
  useConsultFocus('stage2-tab', buildStage2TabConsultFocus(activeTab));
  // AIが対象を反映したとき、その対象のタブに切り替える（削除の後は、残る一覧のタブ）
  const revealAt = useAiHighlightStore((s) => s.at);
  const revealTab = useAiHighlightStore((s) => s.reveal?.tab);
  useEffect(() => {
    if ((revealTab === 'input' || revealTab === 'issues' || revealTab === 'draft' || revealTab === 'final') && Date.now() - revealAt < REVEAL_FRESH_MS) {
      setActiveTab(revealTab);
    }
  }, [revealAt, revealTab]);
  // チャットからの生成・確定の依頼は、画面の既存の処理（ボタンと同じ処理）を、準備と権限の確認の後に一度だけ実行する
  const stage2Command = useStage2CommandStore((s) => s.pending);
  const stage2Busy = generating || generatingFinal || committingFinalStory;
  const stage2RunRef = useRef<{ id: string; kind: Stage2CommandKind } | null>(null);
  const [stage2Settled, setStage2Settled] = useState<string | null>(null);
  useEffect(() => {
    if (!stage2Command || !hydrated || stage2Busy) return;
    const cmd = useStage2CommandStore.getState().take();
    if (!cmd) return;
    const fail = (message: string) => useStage2CommandStore.getState().report({ id: cmd.id, kind: cmd.kind, ok: false, message });
    const userNow = useUserStore.getState();
    const strategyNow = useStrategyStore.getState();
    if (Date.now() > cmd.expiresAt) {
      fail('依頼の有効期限が切れたため、実行しませんでした。もう一度依頼してください。');
      return;
    }
    if (!userNow.isAdmin) {
      fail('この操作は管理者が行えます。');
      return;
    }
    if (cmd.userId !== userNow.user?.id || cmd.companyId !== strategyNow.companyId || cmd.strategyId !== strategyNow.strategyId) {
      fail('企業・戦略・利用者が切り替わったため、実行しませんでした。');
      return;
    }
    if (cmd.kind === 'draft') {
      stage2RunRef.current = { id: cmd.id, kind: cmd.kind };
      void createFullStrategy().then(() => setStage2Settled(cmd.id));
      return;
    }
    if (cmd.kind === 'final') {
      if ((strategyNow.finalStoryFinal?.length ?? 0) > 0) {
        fail('確定済みの最終ストーリーがあるため、上書きしませんでした。');
        return;
      }
      if ((strategyNow.finalStoryEdited?.length ?? 0) > 0) {
        fail('すでに最終ストーリーの案があるため、チャットからは上書きしませんでした。最終ストーリーの画面から操作してください。');
        return;
      }
      if (answers12.some((a) => isDeepDiveUnreflected(a) && !isDeepDiveApplicable(a))) {
        fail('AI深掘りの未反映の回答があるため、チャットからは生成しませんでした。最終ストーリーの画面から操作してください。');
        return;
      }
      stage2RunRef.current = { id: cmd.id, kind: cmd.kind };
      void handleGenerateFinal().then(() => setStage2Settled(cmd.id));
      return;
    }
    if (editingStory.length === 0) {
      fail('確定する最終ストーリーがありません。');
      return;
    }
    stage2RunRef.current = { id: cmd.id, kind: cmd.kind };
    void handleCommitAndBridge().then(() => setStage2Settled(cmd.id));
  }, [stage2Command, hydrated, stage2Busy]);
  useEffect(() => {
    const run = stage2RunRef.current;
    if (!run || stage2Settled !== run.id || stage2Busy) return;
    stage2RunRef.current = null;
    const error = run.kind === 'draft' ? generateError : run.kind === 'final' ? generateFinalError : commitFinalStoryError;
    const message = error
      ? `${run.kind === 'commit' ? '確定' : '生成'}に失敗しました：${error}`
      : run.kind === 'draft'
        ? '戦略の骨子を生成しました。結果は、STAGE2の画面で確認できます。'
        : run.kind === 'final'
          ? '経営戦略書の案を生成しました。結果は、STAGE2の最終ストーリーで確認できます。'
          : '全社戦略を確定し、STAGE3へ引き渡しました。';
    useStage2CommandStore.getState().report({ id: run.id, kind: run.kind, ok: !error, message });
  }, [stage2Settled, stage2Busy, generateError, generateFinalError, commitFinalStoryError]);

  const pageTopRef = useRef<HTMLElement | null>(null);
  const [draftScrollSeq, setDraftScrollSeq] = useState(0);
  useEffect(() => {
    if (draftScrollSeq === 0) return;
    pageTopRef.current?.scrollIntoView({ block: 'start' });
  }, [draftScrollSeq]);

  // ★ editingStory の同期（タブ表示時＆store更新時）
  useEffect(() => {
    if (activeTab === 'final' && displayingStory.length > 0) {
      setEditingStory(displayingStory);
    }
  }, [activeTab, displayingStory]);

  // ★ Step 2: Final タブ表示版を診断ログ
  useEffect(() => {
    if (activeTab === 'final') {
      const usingVersion = finalStoryFinalRaw && finalStoryFinalRaw.length > 0
        ? 'final'
        : finalStoryEditedRaw && finalStoryEditedRaw.length > 0
          ? 'edited'
          : finalStoryDraftRaw && finalStoryDraftRaw.length > 0
            ? 'draft'
            : 'none';

      // ★ TRACE 5: UIが実際に参照しているfieldをfingerprintで記録
      if (typeof window !== 'undefined') {
        import('@/utils/diagnostics/storyFingerprint').then(({ calculateStoryFingerprint, fingerprintToString }) => {
        });
      }

      if (process.env.NEXT_PUBLIC_DEBUG_HYDRATE === '1') {
        console.log('[diag][story][versions]', {
          draftLen: finalStoryDraftRaw?.length ?? 0,
          editedLen: finalStoryEditedRaw?.length ?? 0,
          finalLen: finalStoryFinalRaw?.length ?? 0,
          displayingVersion: usingVersion,
          titles:
            displayingStory.length > 0
              ? displayingStory.map((ch) => ch.title)
              : [],
        });
      }
    }
  }, [activeTab, finalStoryFinalRaw, finalStoryEditedRaw, finalStoryDraftRaw, displayingStory]);

  // 同期ループ防止用
  const lastSyncedAnswersHashRef = useRef<string>('');
  const didInitRef = useRef(false);

  // 診断用 fetch（DEV限定で1回だけ）
  const diagInitRef = useRef(false);

  // Stage1 data fallback loader
  const loadStage1Data = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      // 1) Store
      const result = getStage1DataWithFallback({
        stage1Issues: storeIssues,
        valueAnalysis: storeValueAnalysis,
      }, companyId);

      if (result.source !== 'none' && result.issueBlocks.length > 0) {
        setIssueBlocks(result.issueBlocks);
        setMetricsSummary(result.metricsSummary);
        setDataSource(result.source);
        setLoading(false);
        return;
      }

      // 2) localStorage
      const snapshot = loadStage1SnapshotFromLocalStorage();
      if (isSnapshotOfCompany(snapshot, companyId) && snapshot.issueBlocks.length > 0) {
        setIssueBlocks(snapshot.issueBlocks);
        setMetricsSummary(snapshot.metricsSummary);
        setDataSource('localStorage');
        setStage1Issues(snapshot.issueBlocks);
        setLoading(false);
        return;
      }

      // 3) Supabase (best effort)
      if (companyId) {
        try {
          const { data, error: supaError } = await getFullStrategyDataByCompany(companyId);
          if (!supaError && data) {
            const serverIssues = (data as any).stage1Issues ?? (data as any).stage1_issues ?? [];
            const serverValueAnalysis = (data as any).valueAnalysis ?? (data as any).value_analysis ?? {};
            if (Array.isArray(serverIssues) && serverIssues.length > 0) {
              setIssueBlocks(serverIssues);
              setMetricsSummary(serverValueAnalysis);
              setDataSource('supabase');
              setStage1Issues(serverIssues);
              setLoading(false);
              return;
            }
          }
        } catch (e) {
          console.warn('[Stage2] Supabase fetch failed:', e);
        }
      }

      setDataSource('none');
      setLoading(false);
    } catch (e) {
      console.error('[Stage2] loadStage1Data error:', e);
      setError('データの読み込みに失敗しました');
      setLoading(false);
    }
  }, [storeIssues, storeValueAnalysis, companyId, setStage1Issues]);

  // Stage2 restore via restoreWithAudit
  const restoreStage2Snapshot = useCallback(async () => {
    // ★ 診断：restore 開始
    console.log('[Stage2][diag] restoreStage2Snapshot START', {
      companyId: companyId?.substring(0, 8),
      timestamp: new Date().toISOString(),
    });

    // ★ Use restoreWithAudit for unified restore decision
    const decision = await restoreWithAudit('stage2', companyId, { allowSnapshot: true });

    // 復元中に会社が切り替わった場合、要求した会社のデータを画面へ入れない
    const requestedCompanyId = companyId;
    const isRequestedCompanyStillCurrent = () => {
      const userCompanyId = useUserStore.getState().companyId ?? null;
      const pendingCompanyId = useStrategyStore.getState().pendingCompanyId ?? null;
      return userCompanyId === requestedCompanyId && (!pendingCompanyId || pendingCompanyId === requestedCompanyId);
    };
    if (requestedCompanyId && !isRequestedCompanyStillCurrent()) {
      console.warn('[Stage2] restore discarded: company changed during restore');
      return;
    }

    // ★ TASK 11.6: after restore ログを常時1回出す（DEBUG 無し）
    console.log('[Stage2] after restoreWithAudit', {
      decisionId: decision.decisionId,
      sourceUsed: decision.sourceUsed,
      reason: decision.reason,
      hasHydratedState: !!decision.hydratedState,
    });

    // ★ DIAG: Check what's in the decision state
    console.log('[diag][restore:decision-content]', {
      sourceUsed: decision.sourceUsed,
      hydratedStateFinalStoryDraftLen: decision.hydratedState && Array.isArray((decision.hydratedState as any).finalStoryDraft)
        ? (decision.hydratedState as any).finalStoryDraft.length
        : 'missing',
      dbDataFinalStoryDraftLen: decision.dbData && Array.isArray((decision.dbData as any).finalStoryDraft)
        ? (decision.dbData as any).finalStoryDraft.length
        : 'missing',
      timestamp: new Date().toISOString(),
    });

    // ★ If companyId not ready, defer (do NOT set stage2Ready)
    if (decision.sourceUsed === 'none' && decision.reason === 'companyId_not_ready') {
      console.log('[Stage2] restore deferred: companyId not ready');
      return;
    }

    // ★ If snapshot was cleared due to mismatch, return
    if (decision.sourceUsed === 'none' && decision.didClearSnapshot) {
      console.log('[Stage2] snapshot cleared due to mismatch');
      return;
    }

    // ★ TASK 11.6: DB 採用時に hydratedState を即座に store に反映
    if (decision.sourceUsed === 'db' && decision.hydratedState) {

      // ★ STEP 4: Empty-overwrite guard for DB restore
      // Prevent empty arrays from overwriting existing store values
      const guardedHydratedState = { ...decision.hydratedState };
      const storeState = useStrategyStore.getState();

      // ★ DIAG: Log what's in guardedHydratedState before guard logic
      console.log('[diag][hydrate:pre-guard]', {
        guardedHasCompanyTargets: !!((guardedHydratedState as any).companyTargets),
        guardedHasFinalStoryDraft: !!((guardedHydratedState as any).finalStoryDraft),
        guardedHasFinalStoryEdited: !!((guardedHydratedState as any).finalStoryEdited),
        guardedHasFinalStoryFinal: !!((guardedHydratedState as any).finalStoryFinal),
        guardedFinalStoryDraftLen: Array.isArray((guardedHydratedState as any).finalStoryDraft) ? (guardedHydratedState as any).finalStoryDraft.length : 'N/A',
        storeFinalStoryDraftLen: Array.isArray((storeState as any).finalStoryDraft) ? (storeState as any).finalStoryDraft.length : 'N/A',
        timestamp: new Date().toISOString(),
      });

      // Only restore if array has length > 0, otherwise keep existing store value
      if (Array.isArray((guardedHydratedState as any).companyTargets) && (guardedHydratedState as any).companyTargets.length === 0 && Array.isArray((storeState as any).companyTargets) && (storeState as any).companyTargets.length > 0) {
        delete (guardedHydratedState as any).companyTargets;
        if (process.env.NODE_ENV === 'development') {
          console.log('[diag][guard] Blocked empty companyTargets from overwriting store');
        }
      }
      if (Array.isArray((guardedHydratedState as any).finalStoryDraft) && (guardedHydratedState as any).finalStoryDraft.length === 0 && Array.isArray((storeState as any).finalStoryDraft) && (storeState as any).finalStoryDraft.length > 0) {
        delete (guardedHydratedState as any).finalStoryDraft;
        console.log('[diag][guard] Blocked empty finalStoryDraft from overwriting store');
      }
      if (Array.isArray((guardedHydratedState as any).finalStoryEdited) && (guardedHydratedState as any).finalStoryEdited.length === 0 && Array.isArray((storeState as any).finalStoryEdited) && (storeState as any).finalStoryEdited.length > 0) {
        delete (guardedHydratedState as any).finalStoryEdited;
        console.log('[diag][guard] Blocked empty finalStoryEdited from overwriting store');
      }
      if (Array.isArray((guardedHydratedState as any).finalStoryFinal) && (guardedHydratedState as any).finalStoryFinal.length === 0 && Array.isArray((storeState as any).finalStoryFinal) && (storeState as any).finalStoryFinal.length > 0) {
        delete (guardedHydratedState as any).finalStoryFinal;
        console.log('[diag][guard] Blocked empty finalStoryFinal from overwriting store');
      }

      // ★ 修正：swotSuggestions に対しても empty-overwrite guard を追加
      // swotSuggestions は object で、opportunity/threat配列を持つ
      // DB に保存されていない場合（undefined/null/空object）は store 値を保持
      const hasSwotSuggestions = (guardedHydratedState as any).swotSuggestions &&
        typeof (guardedHydratedState as any).swotSuggestions === 'object' &&
        !Array.isArray((guardedHydratedState as any).swotSuggestions) &&
        (Array.isArray((guardedHydratedState as any).swotSuggestions?.opportunity) ||
         Array.isArray((guardedHydratedState as any).swotSuggestions?.threat));

      const storeHasSwotSuggestions = (storeState as any).swotSuggestions &&
        typeof (storeState as any).swotSuggestions === 'object' &&
        !Array.isArray((storeState as any).swotSuggestions) &&
        (Array.isArray((storeState as any).swotSuggestions?.opportunity) ||
         Array.isArray((storeState as any).swotSuggestions?.threat));

      if (!hasSwotSuggestions && storeHasSwotSuggestions) {
        delete (guardedHydratedState as any).swotSuggestions;
        if (process.env.NODE_ENV === 'development') {
          console.log('[diag][guard] Blocked empty swotSuggestions from overwriting store');
        }
      }

      // ★ DIAG: Log final state before hydration
      console.log('[diag][hydrate:pre-hydration]', {
        finalGuardedFinalStoryDraftLen: Array.isArray((guardedHydratedState as any).finalStoryDraft) ? (guardedHydratedState as any).finalStoryDraft.length : 'missing',
        finalGuardedFinalStoryEditedLen: Array.isArray((guardedHydratedState as any).finalStoryEdited) ? (guardedHydratedState as any).finalStoryEdited.length : 'missing',
        timestamp: new Date().toISOString(),
      });

      const hydratedCompanyId = (guardedHydratedState as any).companyId;
      if (!isRequestedCompanyStillCurrent() || (hydratedCompanyId && hydratedCompanyId !== requestedCompanyId)) {
        console.warn('[Stage2] restore discarded before hydrate: company mismatch', {
          requested: requestedCompanyId?.substring(0, 8),
          hydrated: hydratedCompanyId?.substring(0, 8),
        });
        return;
      }

      useStrategyStore.getState().hydrateFromFullState?.(guardedHydratedState);

      // ★ TRACE 4: Hydrate後のstore状態をfingerprintで確認
      setTimeout(async () => {
        const afterHydrationState = useStrategyStore.getState() as any;
        const { calculateStoryFingerprint, fingerprintToString } = await import('@/utils/diagnostics/storyFingerprint');

      }, 0);

      return;
    }

    // ★ TASK 11-2: DB source (hydratedState なし場合は return)
    if (decision.sourceUsed === 'db') {
      return;
    }

    // ★ If store already has data, no restore needed
    if (decision.sourceUsed === 'store') {
      console.log('[Stage2] using existing store data');
      return;
    }

    // ★ If snapshot is to be used, hydrate from it
    if (decision.sourceUsed === 'snapshot' && decision.snapshotData?.state) {
      const st = decision.snapshotData.state;
      console.log('[Stage2] restoring from snapshot...');

      // ✅ ceoIntent 復元（snapshot → store）
      if (typeof (st as any).ceoIntent === 'string') {
        useStrategyStore.getState().setCeoIntent?.((st as any).ceoIntent);
      }

      // ✅ MVV 復元（snapshot → store）
      if (st.mvv) {
        useStrategyStore.getState().setMVV?.({
          thought: st.mvv.thought ?? '',
          mission: st.mvv.mission ?? '',
          vision: st.mvv.vision ?? '',
          value: st.mvv.value ?? '',
        });
      }

      // ✅ SWOT 復元（snapshot → store）
      if (st.swot) {
        useStrategyStore.getState().setSWOT?.({
          strength: st.swot.strength ?? '',
          weakness: st.swot.weakness ?? '',
          opportunity: st.swot.opportunity ?? '',
          threat: st.swot.threat ?? '',
        });
      }

      // storyDraft
      // ★ 修正：snapshot に storyDraft が存在する場合（DB から返ってきた）、その値を採用
      if ('storyDraft' in st) {
        const sd = st.storyDraft ?? [];
        setStoryDraft(Array.isArray(sd) ? sd : []);
        if (process.env.NODE_ENV === 'development') {
          const len = Array.isArray(sd) ? sd.length : 0;
          console.log('[Stage2] snapshot.storyDraft set (from DB):', len);
          if (len > 0) {
            console.log(
              '[Stage2] snapshot.storyDraft lengths:',
              sd.map((ch: any, i: number) => `Ch${i}: ${(ch?.body || '').length}`)
            );
          }
        }
      }

      // winPatternsCandidate
      // ★ 修正：snapshot に winPatternsCandidate が存在する場合（DB から返ってきた）、その値を採用
      if ('winPatternsCandidate' in st) {
        const wp = st.winPatternsCandidate ?? [];
        setWinPatternsCandidate(Array.isArray(wp) ? wp : []);
        // UIでは選択不要だが、API整合のため内部では先頭を自動参照
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] snapshot.winPatternsCandidate set (from DB):', Array.isArray(wp) ? wp.length : 0);
        }
      }

      /* ★ TASK A-4: answers12 を store 直更新に統一（配列生成して setAnswers12） */
      const a12 = st.answers12 ?? [];
      if (Array.isArray(a12) && a12.length > 0) {
        const current = Array.isArray(answers12) ? answers12 : [];
        const next = mergeSavedAnswers12<Stage2DeepDive>(a12, current);

        // 内容が同じときは書き込まない（setAnswers12 は dirty を立て、「未保存」と不要な自動保存を起こす）
        if (JSON.stringify(next) !== JSON.stringify(current)) setAnswers12(next);
        lastSyncedAnswersHashRef.current = hashAnswers12(next);
      }

      // finalStory
      const fs = st.finalStory ?? [];
      if (Array.isArray(fs) && fs.length > 0) {
        setLocalFinalStory(fs);
        setStoreFinalStory(fs);
        if (process.env.NODE_ENV === 'development') {
          console.log(
            '[Stage2] snapshot.finalStory lengths:',
            fs.map((ch: any, i: number) => `Ch${i}: ${(ch?.body || '').length}`)
          );
        }
      }

      // ✅ finalStoryDraft 復元（3段階編集用）
      // ★ 修正：snapshot が明示的に [] を返してきた場合（削除後の空状態）も上書きする
      if ('finalStoryDraft' in st) {
        const fsd = st.finalStoryDraft ?? [];
        setFinalStoryDraft(Array.isArray(fsd) ? fsd : []);
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] snapshot.finalStoryDraft set (from DB):', Array.isArray(fsd) ? fsd.length : 0);
        }
      }

      // ✅ finalStoryEdited 復元（3段階編集用）
      // ★ 修正：snapshot が明示的に [] を返してきた場合（削除後の空状態）も上書きする
      if ('finalStoryEdited' in st) {
        const fse = st.finalStoryEdited ?? [];
        setFinalStoryEdited(Array.isArray(fse) ? fse : []);
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] snapshot.finalStoryEdited set (from DB):', Array.isArray(fse) ? fse.length : 0);
        }
      }

      // ✅ finalStoryFinal 復元（3段階編集用）
      // ★ 修正：snapshot が明示的に [] を返してきた場合（削除後の空状態）も上書きする
      if ('finalStoryFinal' in st) {
        const fsf = st.finalStoryFinal ?? [];
        commitFinalStory(Array.isArray(fsf) ? fsf : []);
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] snapshot.finalStoryFinal set (from DB):', Array.isArray(fsf) ? fsf.length : 0);
        }
      }

      // ✅ companyTargets 復元（業績目標メトリクス）
      // ★ 修正：snapshot が明示的に [] を返してきた場合（削除後の空状態）も上書きする
      if ('companyTargets' in st) {
        const ct = st.companyTargets ?? [];
        setCompanyTargets(Array.isArray(ct) ? ct : []);
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] snapshot.companyTargets set (from DB):', Array.isArray(ct) ? ct.length : 0);
        }
      }

      console.log(
        `[audit][restore:done] decisionId=${decision.decisionId} sourceUsed=${decision.sourceUsed} strategyId=${decision.strategyId}`,
      );
      lastSyncedAnswersHashRef.current = hashAnswers12(a12);
    }

    // ★ 診断ログ：restore後のstore状態
    if (process.env.NODE_ENV === 'development') {
      const storeState = useStrategyStore.getState();
      console.log('[Stage2] after restore - store state:', {
        companyTargetsCount: Array.isArray((storeState as any).companyTargets) ? (storeState as any).companyTargets.length : 'missing',
        finalStoryDraftCount: Array.isArray((storeState as any).finalStoryDraft) ? (storeState as any).finalStoryDraft.length : 'missing',
        finalStoryEditedCount: Array.isArray((storeState as any).finalStoryEdited) ? (storeState as any).finalStoryEdited.length : 'missing',
        finalStoryFinalCount: Array.isArray((storeState as any).finalStoryFinal) ? (storeState as any).finalStoryFinal.length : 'missing',
        mvvMission: (storeState as any).mission?.slice(0, 30) ?? 'empty',
      });
    }
  }, [setStoreFinalStory, setCompanyTargets, companyId]);

  // ★ TASK 11-1: restore useEffect を membership 不依存に
  // 初回だけロード＆復元（複数回走ってスナップショット保存が暴発するのを防ぐ）
  // NOTE: membership が未確定でも restore は続行（companyId さえあれば OK）
  useEffect(() => {
    if (companyId && !didInitRef.current) {
      didInitRef.current = true;
      loadStage1Data();
      // restoreStage2Snapshot is now async, call it but don't block
      restoreStage2Snapshot().catch((err) => {
        console.error('[Stage2] restore error:', err);
      });
    }
  }, [companyId, loadStage1Data, restoreStage2Snapshot]);

  // ✅ Stage2 入力の自動スナップショット保存（debounce）
  // - 生成ボタンを押さなくても localStorage に残す
  useEffect(() => {
    const t = window.setTimeout(() => {
      const stage2State: Stage2State = {
        ceoIntent,
        mvv: { thought, mission, vision, value },
        swot: { strength, weakness, opportunity, threat },
        storyDraft,
        winPatternsCandidate,
        answers12,
        finalStory: displayingStory,
        finalStoryDraft: finalStoryDraftRaw,
        finalStoryEdited: finalStoryEditedRaw,
        finalStoryFinal: finalStoryFinalRaw,
        companyTargets,
      };

      saveStage2SnapshotToLocalStorage(stage2State, companyId ?? undefined);
      if (process.env.NODE_ENV === 'development') {
        /* ★ TASK 17: TS7006 - 型注釈を追加（a） */
        console.log('[Stage2] autosave snapshot', {
          ceoIntentLen: ceoIntent?.length ?? 0,
          answered: answers12?.filter((a: Stage2Answer) => a.answer?.trim()).length ?? 0,
          hasDraft: storyDraft?.length ?? 0,
          hasWin: winPatternsCandidate?.length ?? 0,
          hasFinal: displayingStory?.length ?? 0,
          companyTargetsCount: companyTargets?.length ?? 0,
          finalStoryDraftCount: finalStoryDraftRaw?.length ?? 0,
          finalStoryEditedCount: finalStoryEditedRaw?.length ?? 0,
          finalStoryFinalCount: finalStoryFinalRaw?.length ?? 0,
        });
      }
    }, 300);

    return () => window.clearTimeout(t);
  }, [
    companyId,
    ceoIntent,
    thought,
    mission,
    vision,
    value,
    strength,
    weakness,
    opportunity,
    threat,
    answers12,
    storyDraft,
    winPatternsCandidate,
    displayingStory,
    finalStoryDraftRaw,
    finalStoryEditedRaw,
    finalStoryFinalRaw,
    companyTargets,
  ]);

  // ★ 削除：fetch-hook は廃止（authFetchJson に統一）

  // ★ 診断用 fetch（DEV限定で1回だけ）
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_DEBUG_DIAG !== '1') return;
    if (diagInitRef.current) return;
    diagInitRef.current = true;

    (async () => {
      try {
        const { ok, data } = await safeGetSession();
        if (!ok) {
          console.log('[diag] safeGetSession failed');
          return;
        }

        const token = data.session?.access_token;
        if (!token) {
          console.log('[diag] no session token');
          return;
        }

        const r = await fetch('/api/diag/whoami', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        console.log('[diag][whoami]', await r.json());
      } catch (e) {
        console.error('[diag] error:', e);
      }
    })();
  }, []);

  /* ★ TASK A-2: local ↔ store 同期 useEffect を削除（answers12 は store 唯一の正に統一） */
  // 削除されたもの：
  // 1. storeAnswers12 -> local sync useEffect（line 1167-1193）
  // 2. local answers12 -> store sync useEffect（line 1196-1223）
  // 理由：答えは store に一本化し、local state では持たないため
  /* ★ TASK A-3 修正版: handleUpdateAnswer を upsert に変更（空配列からも入力可能に） */
  const handleUpdateAnswer = useCallback(
    (id: string, answer: string) => {
      // ★ TASK D: Debug log for input tracking
      console.log('[Stage2] answers12 change', { id, valueLen: answer.length });

      const base = Array.isArray(answers12) ? answers12 : [];
      const idx = base.findIndex((x) => x.id === id);

      if (idx >= 0) {
        // 既存があれば更新
        const next = base.slice();
        next[idx] = { ...next[idx], answer };
        setAnswers12(next);
      } else {
        // 無ければ追加（空配列からでも入力可能に）← ★ 根本修正
        const selectedQ = TEMPLATE12.find((q) => q.id === id);
        setAnswers12([...base, { id, question: selectedQ?.question, answer }]);
      }
    },
    [answers12, setAnswers12]
  );

  /* ★ 修正：12問の"器"を初期化（upsert と組み合わせて安定性UP）*/
  useEffect(() => {
    // 既に何か入っているなら何もしない
    if (Array.isArray(answers12) && answers12.length > 0) return;

    // 12問の器を作る（question も TEMPLATE12 から拾う）
    const seeded: Stage2Answer[] = TEMPLATE12.map((q) => ({
      id: q.id,
      question: q.question,
      answer: '',
    }));
    setAnswers12(seeded);
  }, [answers12, setAnswers12]);

  /* ★ 修正：useAutoSave を Stage2 ページに追加（Stage2 入力の自動保存） */
  useAutoSave({
    enabled: true,
    requireHydrated: true,
    requireSession: true,
    debounceMs: 1200,
    minIntervalMs: 1500,
    mode: 'payload',
  });

  // O/T generation
  const buildOtRequestBody = useCallback(
    () => ({
      companyName: companyName || '',
      industry: industry || '',
      location: headquartersLocation || '',
      employees: employees || '',
      businessContent: businessContent || '',
      mission: mission || '',
      vision: vision || '',
      value: value || '',
      ceoIntent: ceoIntent || '',
      strength: strength || '',
      weakness: weakness || '',
      businessSegments: (businessSegments ?? []).map((s) => ({
        name: s.name,
        scope: s.scope,
        summary: s.summary,
        mainProductsServices: s.mainProductsServices,
        keyCustomers: s.keyCustomers,
        revenue: s.revenue,
        profit: s.profit,
        expansionScope: s.expansionScope,
        overseasRegions: s.overseasRegions,
      })),
      financeRows: buildStage2FinancePayload({
        requestCompanyId: companyId,
        storeCompanyId: useStrategyStore.getState().companyId,
        financePL: useStrategyStore.getState().financePL,
      }),
    }),
    [
      industry,
      headquartersLocation,
      employees,
      businessContent,
      mission,
      vision,
      value,
      ceoIntent,
      strength,
      weakness,
      businessSegments,
      companyId,
      companyName,
    ]
  );

  const handleGenerateOT = useCallback(async (): Promise<boolean> => {
    if (generatingOT || extendingOT || otRequestInFlight.current) return false;

    otRequestInFlight.current = true;
    setGeneratingOT(true);
    setGenerateOTError(null);
    const requestScope = {
      companyId: useStrategyStore.getState().companyId,
      strategyId: useStrategyStore.getState().strategyId,
      userId: useUserStore.getState().user?.id,
    };
    const requestExternalFingerprint = externalAnalysisFingerprintOf({
      companyId: requestScope.companyId,
      companyName,
      industry,
      location: headquartersLocation,
      customerSegment,
      businessContent,
      businessSegments,
      businessPortfolio,
    });

    try {
      const data = await aiFetchJson<any>({ kind: 'stage2.ot', label: '機会・脅威の候補を考えています…' }, '/api/generate-ot', {
        method: 'POST',
        json: buildOtRequestBody(),
        cache: 'no-store',
      });

      const now = useStrategyStore.getState();
      if (!isSameScope(requestScope, { companyId: now.companyId, strategyId: now.strategyId }) || useUserStore.getState().user?.id !== requestScope.userId) {
        setGenerateOTError('会社または戦略が切り替わったため、提案結果は反映しませんでした。');
        return false;
      }

      const opportunities = Array.isArray(data.opportunity) ? data.opportunity : [];
      const threats = Array.isArray(data.threat) ? data.threat : [];
      if (opportunities.length === 0 && threats.length === 0) {
        setGenerateOTError('提案の候補が返りませんでした。時間をおいて再度お試しください。');
        return false;
      }

      now.setSwotSuggestions({
        ...now.swotSuggestions,
        opportunity: opportunities,
        threat: threats,
        generatedAt: new Date().toISOString(),
        sources: Array.isArray(data.sources) ? data.sources : undefined,
        insights: data.insights && Array.isArray(data.insights.opportunity) ? data.insights : undefined,
        diagnostics: { ...data.meta?.diagnostics, issueWebStatus: data.meta?.webSearch?.status, issueSearchCalls: data.meta?.webSearch?.searchCalls },
        evidence: data.meta?.evidence ?? undefined,
        customerNeedMode: data.customerNeedMode === 'v2' ? 'v2' : undefined,
        analysisScopeFingerprint: requestExternalFingerprint,
      });
      return true;
    } catch (e: any) {
      console.error('[Stage2] Generate O/T error:', e);
      setGenerateOTError(otErrorMessage(e));
      return false;
    } finally {
      otRequestInFlight.current = false;
      setGeneratingOT(false);
    }
  }, [generatingOT, extendingOT, buildOtRequestBody, companyName, industry, headquartersLocation, customerSegment, businessContent, businessSegments, businessPortfolio]);

  const handleAnalyzeIssues = useCallback(async () => {
    if (issueAnalysisInFlight.current) return;
    issueAnalysisInFlight.current = true;
    const runId = ++issueAnalysisRunRef.current;
    const start = useStrategyStore.getState();
    const scope = { companyId: start.companyId, strategyId: start.strategyId, userId: useUserStore.getState().user?.id, runId };
    const scopeIsCurrent = () => {
      const latest = useStrategyStore.getState();
      return isIssueAnalysisScopeCurrent(scope, { companyId: latest.companyId, strategyId: latest.strategyId, userId: useUserStore.getState().user?.id, runId: issueAnalysisRunRef.current });
    };
    const inputSignature = (state: ReturnType<typeof useStrategyStore.getState>) => JSON.stringify({
      strategyDataId: state.strategyId, companyId: state.companyId, ceoIntent: state.ceoIntent ?? '',
      mvv: { thought: state.thought ?? '', mission: state.mission ?? '', vision: state.vision ?? '', value: state.value ?? '' },
      targets: state.companyTargets ?? [], finance: state.financePL ?? [], issueBlocks,
      business: { industry, businessContent, businessSegments }, portfolio: state.businessPortfolio,
      swot: { strength: state.strength ?? '', weakness: state.weakness ?? '', opportunity: state.opportunity ?? '', threat: state.threat ?? '' },
      externalScopeFingerprint: externalAnalysisFingerprintOf({ companyId: state.companyId, companyName: state.companyName, industry: state.industry, location: state.location, customerSegment: state.customerSegment, businessContent: state.businessContent, businessSegments: state.businessSegments, businessPortfolio: state.businessPortfolio }),
    });
    const startingInputSignature = inputSignature(start);
    setActiveTab('issues');
    setIssueAnalysisError(null);
    setAnalyzingIssues(true);
    const st = start;
    if (!st.swotSuggestions?.generatedAt || st.swotSuggestions.analysisScopeFingerprint !== currentExternalFingerprint) {
      setIssueAnalysisError('市場分析を実行してから、戦略案を作成してください。');
      setActiveTab('issues');
      issueAnalysisInFlight.current = false;
      setAnalyzingIssues(false);
      return;
    }
    try {
      const analysisInput = {
        strategyDataId: st.strategyId,
        companyId: st.companyId,
        externalScopeFingerprint: st.swotSuggestions?.analysisScopeFingerprint,
        ceoIntent: st.ceoIntent ?? '',
        mvv: { thought: st.thought ?? '', mission: st.mission ?? '', vision: st.vision ?? '', value: st.value ?? '' },
        targets: st.companyTargets ?? [], finance: st.financePL ?? [], issueBlocks,
        business: { industry, businessContent, businessSegments }, portfolio: st.businessPortfolio,
        swot: { strength: st.strength ?? '', weakness: st.weakness ?? '', opportunity: st.opportunity ?? '', threat: st.threat ?? '' },
        otAnalysis: { generatedAt: st.swotSuggestions?.generatedAt, opportunity: st.swotSuggestions?.opportunity, threat: st.swotSuggestions?.threat, insights: st.swotSuggestions?.insights, sources: st.swotSuggestions?.sources, evidence: st.swotSuggestions?.evidence, candidatePool: st.swotSuggestions?.candidatePool, selection: st.swotSuggestions?.selection, analysisScopeFingerprint: st.swotSuggestions?.analysisScopeFingerprint },
        priorIssues: (st.swotSuggestions?.issueAnalysis?.issues ?? []).map((issue: any) => ({ id: issue.id, title: issue.title })),
      };
      const { priorIssues: _priorIssueContext, ...fingerprintedInput } = analysisInput;
      const fingerprint = issueAnalysisFingerprintOf(fingerprintedInput);
      const result = await aiFetchJson<any>({ kind: 'stage2.draft', label: 'SWOTを統合して重要な経営課題を整理しています…' }, '/api/stage2/analyze-issues', { method: 'POST', json: { ...analysisInput, confirmedYenYears: st.financeUnitConfirmed?.pl ?? [] }, cache: 'no-store' });
      if (!scopeIsCurrent()) return;
      const latest = useStrategyStore.getState();
      const latestOtSnapshot = { generatedAt: latest.swotSuggestions?.generatedAt, opportunity: latest.swotSuggestions?.opportunity, threat: latest.swotSuggestions?.threat, insights: latest.swotSuggestions?.insights, sources: latest.swotSuggestions?.sources, evidence: latest.swotSuggestions?.evidence, candidatePool: latest.swotSuggestions?.candidatePool, selection: latest.swotSuggestions?.selection, analysisScopeFingerprint: latest.swotSuggestions?.analysisScopeFingerprint };
      if (inputSignature(latest) !== startingInputSignature || JSON.stringify(latestOtSnapshot) !== JSON.stringify(analysisInput.otAnalysis)) {
        setIssueAnalysisError('入力や外部分析が処理中に変更されたため、最新の内容で再分析してください。');
        setActiveTab('issues');
        return;
      }
      const edits = latest.swotSuggestions?.issueEdits ?? {};
      const resultIssues = Array.isArray(result.issues) ? result.issues : [];
      latest.setSwotSuggestions({ ...latest.swotSuggestions, issueAnalysis: { issues: separateIssueIds(resultIssues, latest.swotSuggestions?.issueEditBases, edits), generatedAt: result.generatedAt, inputFingerprint: fingerprint }, issueEdits: edits, issueEditBases: latest.swotSuggestions?.issueEditBases ?? {} });
      return useStrategyStore.getState().swotSuggestions;
    } catch (error) {
      console.error('[Stage2] Issue analysis failed', error);
      setIssueAnalysisError('経営課題の分析に失敗しました。入力や権限を確認して再度お試しください。');
      setActiveTab('issues');
    } finally { if (runId === issueAnalysisRunRef.current) { issueAnalysisInFlight.current = false; setAnalyzingIssues(false); } }
  }, [issueBlocks, industry, businessContent, businessSegments, currentExternalFingerprint]);

  // さらに探索（追加探索）。既存の候補は残し、重複と上限を見て新しい候補だけを加える
  const handleExtendOT = useCallback(async () => {
    if (extendInFlight.current || generatingOT) return;
    const st = useStrategyStore.getState();
    const current = st.swotSuggestions;
    const existingCandidates = opportunityCandidatesOf(current);
    const plan = extendPlanOf({
      count: existingCandidates.length,
      busy: false,
      locked: readOnly || disabled,
    });
    if (!plan.enabled) {
      setExtendError(plan.reason ?? '追加探索を実行できません');
      return;
    }

    const requestScope = { companyId: st.companyId, strategyId: st.strategyId };
    extendInFlight.current = true;
    setExtendingOT(true);
    setExtendMessage(null);
    setExtendError(null);
    try {
      const data = await aiFetchJson<{ insights?: { opportunity?: OpportunityItem[] } }>({ kind: 'stage2.ot', label: '機会・脅威の候補を考えています…' }, '/api/generate-ot', {
        method: 'POST',
        json: {
          ...buildOtRequestBody(),
          mode: 'extend',
          ...(useStrategyStore.getState().swotSuggestions?.customerNeedMode === 'v2' ? { customerNeedMode: 'v2' as const } : {}),
          ...(current?.evidence ? { evidence: current.evidence } : {}),
          existing: existingCandidates.map((c) => ({ text: c.text, group: c.group })),
        },
        cache: 'no-store',
      });

      const now = useStrategyStore.getState();
      if (!isSameScope(requestScope, { companyId: now.companyId, strategyId: now.strategyId })) {
        setExtendError('会社または戦略が切り替わったため、追加結果は反映しませんでした。');
        return;
      }
      const items = Array.isArray(data?.insights?.opportunity) ? data.insights.opportunity : [];
      const added = now.appendSwotOpportunities(items);
      setExtendMessage(
        added > 0
          ? `${added}件を追加しました。`
          : '追加できる新しい候補はありませんでした（重複、または上限）。'
      );
    } catch (e: unknown) {
      console.error('[Stage2] Extend O/T error:', e);
      setExtendError(`追加探索に失敗しました。既存の候補はそのまま残っています。${otErrorMessage(e)}`);
    } finally {
      extendInFlight.current = false;
      setExtendingOT(false);
    }
  }, [buildOtRequestBody, generatingOT, readOnly, disabled]);

  const handleRemoveCandidate = useCallback((candidateId: string) => {
    const st = useStrategyStore.getState();
    const entry = selectedEntryOf(st.swotSuggestions, candidateId);
    if (!entry) return;
    if (entry.kind === 'opportunity') st.removeSwotOpportunity(entry.text);
    else st.removeSwotThreat(entry.text);
  }, []);

  // Draft generation
  const handleGenerate = useCallback(
    async (e?: React.MouseEvent<HTMLButtonElement>, analyzedSuggestions?: Awaited<ReturnType<typeof handleAnalyzeIssues>>) => {
      // ★ (1) 関数到達ログ
      const isPing = !!e?.shiftKey;
      console.log('[Stage2] handleGenerate ENTER', { at: new Date().toISOString(), pingMode: isPing, shiftKey: !!e?.shiftKey });

      // ★ precheck（ここだけ return OK）
      if (generating) {
        console.log('[Stage2] handleGenerate EARLY RETURN: already generating');
        return;
      }

      const issueBlocksCount = issueBlocks?.length ?? 0;
      console.log('[Stage2] precheck', {
        issueBlocksCount,
        hasMetricsSummary: !!metricsSummary,
        hasMVV: !!(mission || vision || value || thought),
        hasSWOT: !!(strength || weakness || opportunity || threat),
      });

      if (issueBlocksCount === 0) {
        console.warn('[Stage2] precheck failed: issueBlocks empty');
        setGenerateError('論点（issueBlocks）が空です。STAGE1を完了してください。');
        return;
      }

      const scopeAtStart = captureSaveScope();

      // ★ precheck 成功後、初めて setGenerating(true)
      setGenerateError(null);
      setSaveWarning(null);
      setGenerating(true);
      console.log('[Stage2] after setGenerating(true)');

      // AbortController（55秒タイムアウト）
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;
      let didTimeout = false;
      let done = false; // ★追加：レース防止（レスポンス受領後は abort しない）

      // ★追加：abort reason を明示 + done フラグでレース防止
      const abortByTimeout = () => {
        if (done) return;
        didTimeout = true;
        try {
          controller.abort(new DOMException('timeout', 'AbortError'));
        } catch {
          // noop
        }
      };

      try {
        // ★ 修正2：120秒にタイムアウト（デバッグ用：サーバ側の速度確認）
        const TIMEOUT_MS = 120_000;
        timer = setTimeout(abortByTimeout, TIMEOUT_MS);

        // ★ payload 生成を try 内に（ここで例外が出ると finally で必ず清掃される）
        const segmentNames = Array.isArray(businessSegments)
          ? businessSegments
              .map((s: any) => (typeof s?.name === 'string' ? s.name.trim() : ''))
              .filter(Boolean)
          : [];

        // ★ ログ：入力内容の確認（整合性チェック用）
        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] send businessSegments count:', businessSegments?.length ?? 0);
          console.log('[Stage2] send businessPortfolio exists:', !!businessPortfolio);
          console.log(
            '[Stage2] send ceoIntent_len:',
            ceoIntent?.length ?? 0,
            '(content:',
            ceoIntent?.substring(0, 50) ?? 'empty',
            ')'
          );
          console.log('[Stage2] send mvv:', {
            mission_len: mission?.length ?? 0,
            vision_len: vision?.length ?? 0,
            value_len: value?.length ?? 0,
            thought_len: thought?.length ?? 0,
          });
          console.log('[Stage2] send swot lens:', {
            S: strength?.length ?? 0,
            W: weakness?.length ?? 0,
            O: opportunity?.length ?? 0,
            T: threat?.length ?? 0,
          });
          console.log(
            '[Stage2] send swotSuggestions:',
            swotSuggestions
              ? { opp_count: swotSuggestions.opportunity?.length, thr_count: swotSuggestions.threat?.length }
              : 'none'
          );
        }

        // ★ 現在編集中の strategy_data.id を取得
        const strategyId = useStrategyStore.getState().strategyId;

        const payload: any = {
          issueBlocks,
          metricsSummary,
          companyTargets,
          ceoIntent,
          mvv: { thought, mission, vision, value },
          swot: { strength, weakness, opportunity, threat },
          swotSuggestions: analyzedSuggestions ? withoutCandidateState(analyzedSuggestions) : swotSuggestionsForStrategy,
          answers12,
          industry,
          segments: segmentNames,
          businessSegments,
          businessPortfolio: resolvePortfolioForStrategy(useStrategyStore.getState()),
          strategyDataId: strategyId,
        };

        // ★ Shift キー押下時は PING モード
        if (isPing) {
          payload.__ping = true;
          console.log('[Stage2] PING MODE ACTIVATED - __ping added to payload');
        }

        // ★ (3) API 呼び出し（Bearer 自動付与）
        const url = '/api/stage2/generate-draft';
        console.log('[Stage2] BEFORE fetch', {
          url,
          issueBlocksCount,
          payloadSize: JSON.stringify(payload).length,
          pingMode: isPing,
        });

        let data: any;
        try {
          data = await aiFetchJson<any>({ kind: 'stage2.draft', label: '全社戦略のたたき台を作成しています…' }, url, {
            method: 'POST',
            signal: controller.signal,
            json: payload,
          });

          // ★★★ 重要：レスポンスが返った時点で timeout を解除する（本文読取/parse 中に abort されるのを防ぐ）
          done = true; // ★追加：これ以上 abort させない（race 防止）
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }

          // ★ (4) fetch 直後ログ
          console.log('[Stage2] AFTER fetch', { status: 200, ok: true });
        } catch (error) {
          done = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          throw error;
        }

        // ★ PING モード レスポンス確認
        if (isPing && data.__pong === true) {
          console.log('[Stage2] PING MODE SUCCESS - API is alive', {
            timestamp: data.timestamp,
            message: data.message,
          });
          // ユーザーに確認メッセージを表示
          const msgText = `✓ API疎通確認成功\n${data.message}\nタイムスタンプ: ${data.timestamp}`;
          alert(msgText);
          // ★ PING 成功時は処理完了（storyDraft 反映は不要）
          throw new Error('PING_MODE_SUCCESS'); // 意図的に throw して finally へ
        }

        const newStoryDraft: StoryChapter[] = Array.isArray(data.storyDraft) ? data.storyDraft : [];
        const newWinPatterns: WinPatternCandidate[] = Array.isArray(data.winPatternsCandidate) ? data.winPatternsCandidate : [];

        if (process.env.NODE_ENV === 'development') {
          console.log(
            '[Stage2] API response storyDraft lengths:',
            newStoryDraft.map((ch, i) => `Ch${i}: ${ch.body.length}`)
          );
          console.log('[Stage2] API response winPatternsCandidate count:', newWinPatterns.length);
        }

        if (scopeAtStart && !isSaveScopeCurrent(scopeAtStart)) {
          console.warn('[Stage2] 会社・戦略が切り替わったため、生成結果を破棄しました');
          return;
        }

        /* ★ TASK 16: store setter を呼び出し（local state ではなく store に保存） */
        applyGeneratedStoryDraft(newStoryDraft);
        setWinPatternsCandidate(newWinPatterns);

        if (process.env.NODE_ENV === 'development') {
          console.log('[Stage2] Generated data set to store:', {
            storyDraft_len: newStoryDraft.length,
            winPatterns_len: newWinPatterns.length,
            source: 'store setter',
          });
        }

        // Auto navigate to Draft tab
        setActiveTab('draft');
        setDraftScrollSeq((n) => n + 1);

        const stage2State: Stage2State = {
          ceoIntent,
          mvv: { thought, mission, vision, value },
          swot: { strength, weakness, opportunity, threat },
          storyDraft: newStoryDraft,
          winPatternsCandidate: newWinPatterns,
          answers12,
        };
        saveStage2SnapshotToLocalStorage(stage2State, scopeAtStart?.companyId ?? companyId ?? undefined);

        // Supabase best effort
        if (scopeAtStart) {
          try {
            const storeState = useStrategyStore.getState() as any;
            const savePayload = {
              ...storeState,
              storyDraft: newStoryDraft,  // ★ 修正：story ではなく storyDraft として保存
              stage2FinalDocumentEdits: withStoredConfirmedRecord(
                withMidtermSnapshot(editingDocumentEdits, midtermStrategy),
                storeState.stage2FinalDocumentEdits,
              ),  // ★ 補助セクション編集内容を明示的に含める
            };

            console.log('[Stage2] DB save attempt:', {
              userId,
              companyId,
              hasMVV: !!(savePayload.mission || savePayload.vision),
              payloadKeyCount: Object.keys(savePayload).length,
              // ★ 診断：新フィールドが payload に入ってるか
              companyTargetsInPayload: Array.isArray((savePayload as any).companyTargets) ? (savePayload as any).companyTargets.length : 'missing',
              finalStoryDraftInPayload: Array.isArray((savePayload as any).finalStoryDraft) ? (savePayload as any).finalStoryDraft.length : 'missing',
              finalStoryEditedInPayload: Array.isArray((savePayload as any).finalStoryEdited) ? (savePayload as any).finalStoryEdited.length : 'missing',
              finalStoryFinalInPayload: Array.isArray((savePayload as any).finalStoryFinal) ? (savePayload as any).finalStoryFinal.length : 'missing',
            });

            const saveResult = await runInSaveScope(scopeAtStart, () =>
              saveWithAudit(savePayload, scopeAtStart.userId, scopeAtStart.companyId, stage2SaveRevision(storeState), {}, 'stage2:handleGenerate'),
            );
            if (saveResult === SAVE_SCOPE_CHANGED || !isSaveScopeCurrent(scopeAtStart)) return;

            if (saveResult.error === null) {
              console.log('[Stage2] ✅ DB save SUCCESS:', {
                revision: saveResult.data?.revision,
                strategyId: saveResult.data?.strategyId,
              });

              // ★ Sync revision/strategyId to store to prevent REVISION_CONFLICT
              useStrategyStore.getState().markSavedPayload(savePayload, saveResult.data?.revision);
              if (saveResult.data?.strategyId) {
                useStrategyStore.getState().setStrategyId(saveResult.data.strategyId);
              }
            } else {
              console.error('[Stage2] ❌ DB save FAILED:', {
                status: (saveResult.error as any)?.status,
                code: (saveResult.error as any)?.code,
                message: (saveResult.error as any)?.message,
                hint: (saveResult.error as any)?.hint,
              });
              setSaveWarning(
                `DB保存に失敗しましたが、ローカル snapshot に保存済みです。エラー: ${(saveResult.error as any)?.message || '不明なエラー'}`
              );
            }
          } catch (saveError) {
            console.error('[Stage2] ❌ DB save EXCEPTION:', saveError);
            setSaveWarning('サーバー保存に失敗しましたが、ローカルに保存済みです');
          }
        }
      } catch (e: any) {
        // ★ PING モード成功時の特別処理
        if (e?.message === 'PING_MODE_SUCCESS') {
          console.log('[Stage2] PING mode completed successfully');
          setGenerateError(null);
        } else {
          // ★ エラーハンドリング
          let errorMsg = 'たたき台の生成に失敗しました';

          // AbortError / aborted
          if (e?.name === 'AbortError' || e?.message?.includes('aborted')) {
            // ★ timeout 由来かどうかを確定
            if (didTimeout) {
              errorMsg = 'たたき台の生成がタイムアウトしました（55秒以上かかりました）。再度実行してください。';
            } else {
              errorMsg = '通信が中断されました（abort）。ネットワーク/拡張機能/画面遷移などを確認してください。';
            }
          } else if (e instanceof AuthFetchError) {
            const failure = describeDraftHttpError(e);
            errorMsg = failure.message;
            console.warn('[Stage2] Draft generation failed', failure.diagnostic);
          } else {
            console.warn('[Stage2] Draft generation failed', { name: e?.name });
          }
          setGenerateError(errorMsg);
        }
      } finally {
        // ★ 必ず実行される（return禁止で絶対に到達）
        done = true; // ★追加：timeout abort を確実に防ぐ
        if (timer) clearTimeout(timer);
        setGenerating(false);
        console.log('[Stage2] finally: setGenerating(false) - ALWAYS EXECUTED');
      }
    },
    [
      generating,
      issueBlocks,
      metricsSummary,
      companyTargets,
      ceoIntent,
      thought,
      mission,
      vision,
      value,
      strength,
      weakness,
      opportunity,
      threat,
      swotSuggestions,
      companyTargets,
      currentIssueFingerprint,
      swotSuggestionsForStrategy,
      externalAnalysisCurrent,
      issueAnalysisStale,
      industry,
      businessSegments,
      businessPortfolio,
      companyId,
      userId,
    ]
  );

  const createFullStrategy = async () => {
    if (generating || generatingOT || extendingOT || issueAnalysisInFlight.current) return;
    setGenerateError(null);
    const currentSuggestions = useStrategyStore.getState().swotSuggestions;
    const reusableAnalysis = externalAnalysisCurrent &&
      currentSuggestions?.issueAnalysis?.inputFingerprint === currentIssueFingerprint;
    const analyzed = reusableAnalysis ? currentSuggestions : await handleAnalyzeIssues();
    if (analyzed) await handleGenerate(undefined, analyzed);
  };

  const analyzeMarket = async () => {
    setIssueAnalysisError(null);
    setGenerateError(null);
    setActiveTab('issues');
    await handleGenerateOT();
  };

  // Final generation（※こちらも timeout が絡むなら同じ問題が出るので対策を入れる）
  const finalGenRunRef = useRef(0);

  const hasPendingDeepDive = answers12.some(isDeepDiveApplicable);

  const handleGenerateFinal = useCallback(async (retryOnly = false) => {
    if (generatingFinal || committingFinalStory || storyEditMode) return;

    // ★ ガード：strategyId と companyId が両方存在するか確認
    const current = useStrategyStore.getState();
    if (!current.companyId || !current.strategyId) {
      setGenerateFinalError('戦略データIDを取得できません。ページを再読み込みしてください。');
      return;
    }

    const scopeAtStart = captureSaveScope();

    // ★ 未反映の深掘り回答を元回答へ反映してから生成する（元の回答が変更されたものは上書きせず確認する）
    const allAnswers12 = retryOnly ? [] : current.answers12 ?? [];
    const skippedDeepDives = allAnswers12.filter((a) => isDeepDiveUnreflected(a) && !isDeepDiveApplicable(a));

    if (skippedDeepDives.length > 0) {
      const confirmed = window.confirm(
        `AI深掘りの回答が${skippedDeepDives.length}件、元の回答の変更後のため反映されていません。\n反映しないまま『経営の意図』を生成しますか？`
      );
      if (!confirmed) {
        return;
      }
    }

    for (const answer of allAnswers12) {
      if (!isDeepDiveApplicable(answer)) continue;
      const patch = buildDeepDiveApplyPatch(answer);
      if (patch) current.updateAnswer12(answer.id, patch);
    }
    const latestAnswers12 = useStrategyStore.getState().answers12;

    console.log('[Stage2] generate final story: start');

    setGeneratingFinal(true);
    setGenerateFinalError(null);
    const runId = ++finalGenRunRef.current;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let didTimeout = false;
    let done = false;

    const abortByTimeout = () => {
      if (done) return;
      didTimeout = true;
      try {
        controller.abort(new DOMException('timeout', 'AbortError'));
      } catch {
        // noop
      }
    };

    try {
      const TIMEOUT_MS = 180_000; // クライアント側はAPIより長めに待つ（実際の上限はサーバ側で制御）
      timer = setTimeout(abortByTimeout, TIMEOUT_MS);

      const segmentNames = Array.isArray(businessSegments)
        ? businessSegments
            .map((s: any) => (typeof s?.name === 'string' ? s.name.trim() : ''))
            .filter(Boolean)
        : [];

      const payload = {
        issueBlocks,
        metricsSummary,
        mvv: { thought, mission, vision, value },
        swot: { strength, weakness, opportunity, threat },
        storyDraft,
        winPatternsCandidate,
        selectedWinPatternId,
        swotSuggestions: swotSuggestionsForStrategy,
        answers12: latestAnswers12,
        companyTargets,
        industry,
        segments: segmentNames,
        businessSegments,
        businessPortfolio: resolvePortfolioForStrategy(useStrategyStore.getState()),
        // ★ ceoIntent：経営者の意思・原点・譲れない価値観（最終ストーリーに反映）
        ceoIntent,
        confirmedYenYears: useStrategyStore.getState().financeUnitConfirmed?.pl,
        csvFinanceData: buildStage2FinancePayload({
          requestCompanyId: companyId,
          storeCompanyId: useStrategyStore.getState().companyId,
          financePL: useStrategyStore.getState().financePL,
        }),
        // ★ strategyDataId を必須で送信（API側で strategyId + companyId の二重チェックのため）
        strategyDataId: strategyId,
        companyId,
      };

      console.log('[Stage2] generate final story: payload size', JSON.stringify(payload).length);
      console.time('[Stage2] generate final story duration');

      const generate = async (retry: boolean) => {
        const source = useStrategyStore.getState();
        const generation = source.stage2FinalDocumentEdits?.generation;
        if (retry && !generation?.pending) return false;
        const id = retry ? generation!.id : crypto.randomUUID();
        let data: any;
        try {
          data = await aiFetchJson<any>({ kind: 'stage2.final', label: retry ? '保存済みの本文から結論と中計を作成しています…' : '経営戦略の最終ストーリーを作成しています…' }, '/api/stage2/generate-final', {
            method: 'POST',
            signal: controller.signal,
            json: retry ? { ...payload, retryGenerationId: id, expectedRevision: stage2SaveRevision(source) } : payload,
          });
        } catch (e: any) {
          done = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          console.error('[Stage2] generate final story: fetch failed', e);

          const msg = didTimeout
            ? '生成処理がタイムアウトしました。入力データ量が多いか、処理に時間がかかっています。少し時間を置いて再度お試しください。'
            : e instanceof AuthFetchError
            ? e.status === 401
              ? 'セッションが切れています。ログインし直してください。'
              : e.status === 422
              ? incompleteChapterMessage(e.bodyText) ?? FINAL_STORY_INVALID_MESSAGE
              : e.bodyText || e.message
            : e?.message || 'API error';
          throw new Error(msg);
        }
        if (!scopeAtStart || !isSaveScopeCurrent(scopeAtStart) || runId !== finalGenRunRef.current) return false;
        const storeState = useStrategyStore.getState();
        if (storeState.version !== source.version || storeState.strategyId !== source.strategyId ||
            (retry && !isSameStoryChapters(data?.finalStory, source.finalStoryEdited ?? []))) {
          throw new Error('生成中に入力が変わりました。保存した内容を確認して再実行してください。');
        }
        if (retry && (!data?.midtermStrategy || !data?.conclusion)) {
          throw new Error('本文は保存済みです。結論と中計を再生成してください。');
        }
        const edits = generatedDocument({
          id, retry, confirmed: !!storeState.finalStoryFinal?.length,
          previous: storeState.stage2FinalDocumentEdits, previousPlan: storeState.midtermStrategy,
          previousConclusion: storeState.stage2FinalGeneratedConclusion, previousChapters: storeState.finalStoryEdited,
          conclusion: data?.conclusion, plan: data?.midtermStrategy,
        });
        const patch = {
          finalStoryDraft: retry ? storeState.finalStoryDraft : data?.finalStory,
          finalStoryEdited: data?.finalStory,
          stage2FinalDocumentEdits: edits,
        };
        const savePayload = buildSavePayload({ ...storeState, ...patch });
        const outcome = await commitFinalStoryDraft({
          chapters: patch.finalStoryDraft, runId,
          latestRunId: () => finalGenRunRef.current,
          isScopeCurrent: () => isSaveScopeCurrent(scopeAtStart),
          save: async () => {
            const key = '__generation_save_in_progress__';
            try {
              localStorage.setItem(key, JSON.stringify({ expiresAt: Date.now() + 15000, operationId: id }));
            } catch {}
            try {
              const result = await runInSaveScope(scopeAtStart, () =>
                saveWithAudit(savePayload, scopeAtStart.userId, scopeAtStart.companyId, stage2SaveRevision(storeState), {}, 'stage2:generateFinal'),
              );
              if (result === SAVE_SCOPE_CHANGED) return null;
              if (result.error) return result;
              if (typeof result.data?.revision !== 'number' ||
                  !isSameStoryChapters(result.data.finalStoryEdited, patch.finalStoryEdited) ||
                  !sameDocument(result.data.stage2FinalDocumentEdits, edits)) return { data: null, error: null };
              return result;
            } finally {
              try {
                if (JSON.parse(localStorage.getItem(key) ?? 'null')?.operationId === id) localStorage.removeItem(key);
              } catch {}
            }
          },
          onSaved: (revision) => {
            const latest = useStrategyStore.getState();
            if ((latest.revision ?? 0) > (revision ?? 0)) {
              throw new Error('保存中に新しい版が読み込まれたため、生成結果の反映を中止しました。');
            }
            if (runId === finalGenRunRef.current) latest.markSavedPayload(savePayload, revision);
          },
          apply: () => {
            const latest = useStrategyStore.getState();
            if (!sameDocument(latest.stage2FinalDocumentEdits, storeState.stage2FinalDocumentEdits) ||
                !sameDocument(latest.finalStoryEdited, storeState.finalStoryEdited) ||
                !sameDocument(latest.finalStoryDraft, storeState.finalStoryDraft)) {
              throw new Error('保存中に戦略案が編集されました。画面の編集内容は保持しています。');
            }
            // Apply precisely the acknowledged patch, without side-effecting setters or a second timestamp.
            useStrategyStore.setState((latest) => ({
              ...patch, version: (latest.version ?? 0) + 1, dirty: true,
            }));
            useStrategyStore.getState().settleDirtyIfSaved();
            setEditingDocumentEdits(edits);
            setEditingStory(patch.finalStoryEdited);
            setStoryViewMode(retry ? 'edited' : 'draft');
            setCommitSuccessful(false);
            setCommitStage3Failed(false);
            setCommitFinalStoryError(null);
            setActiveTab('final');
            saveStage2SnapshotToLocalStorage({
              ceoIntent, mvv: { thought, mission, vision, value }, swot: { strength, weakness, opportunity, threat },
              storyDraft, winPatternsCandidate, answers12: storeState.answers12, finalStory: patch.finalStoryEdited,
              finalStoryDraft: patch.finalStoryDraft,
            } as Stage2State, scopeAtStart.companyId);
          },
        });

        if (outcome.status === 'invalid') {
          throw new Error(FINAL_STORY_INVALID_MESSAGE);
        }
        if (outcome.status === 'save_failed' || outcome.status === 'not_persisted') {
          setGenerateFinalError(
            (outcome.status === 'save_failed' ? stage2ConflictMessage(outcome.error) : null) ??
              FINAL_STORY_SAVE_FAILED_MESSAGE,
          );
          return;
        }
        if (outcome.status !== 'applied') {
          console.warn('[Stage2] 最終ストーリーの生成結果を反映しませんでした（古い生成結果、または会社・戦略の切替）', outcome.status);
          return;
        }

        return edits.generation?.pending;
      };
      if (await generate(retryOnly) && !retryOnly && !useStrategyStore.getState().dirty) {
        await generate(true);
      }
    } catch (e: any) {
      console.error('[Stage2] GenerateFinal error:', e);

      if (e?.name === 'AbortError' || e?.message?.includes('aborted')) {
        setGenerateFinalError(
          didTimeout
            ? '経営戦略の生成がタイムアウトしました。入力データ量が多いか、処理に時間がかかっています。少し時間を置いて再度実行してください。'
            : '通信が中断されました（abort）。ネットワーク/拡張機能/画面遷移などを確認してください。'
        );
      } else {
        setGenerateFinalError(e?.message || '経営戦略の生成に失敗しました');
      }
    } finally {
      done = true;
      if (timer) clearTimeout(timer);
      console.timeEnd('[Stage2] generate final story duration');
      setGeneratingFinal(false);
    }
  }, [
    generatingFinal, committingFinalStory, storyEditMode, strategyId, ceoIntent,
    issueBlocks,
    metricsSummary,
    thought,
    mission,
    vision,
    value,
    strength,
    weakness,
    opportunity,
    threat,
    storyDraft,
    winPatternsCandidate,
    selectedWinPatternId,
    swotSuggestions,
    currentIssueFingerprint,
    swotSuggestionsForStrategy,
    companyTargets,
    industry,
    businessSegments,
    businessPortfolio,
    companyId,
    setFinalStoryDraft,
  ]);

  /* ★ STAGE2確定＆STAGE3引き渡し処理 */
  const handleCommitAndBridge = useCallback(async () => {
    if (committingFinalStory || generatingFinal || !editingStory.length) return;
    if (pendingPlan) {
      setCommitFinalStoryError('今回の本文に対応する中計設計と結論が未生成です。');
      return;
    }
    const targetMismatches = documentIssues.filter((issue) => issue.kind === 'target_mismatch');
    if (targetMismatches.length > 0) {
      setCommitFinalStoryError(
        '本文の売上・営業利益の記述が、登録済みの業績目標と一致しないため確定できません。下記の箇所を修正してから、もう一度確定してください。' +
          targetMismatches
            .map((issue) =>
              issue.kind === 'target_mismatch'
                ? ` 【${issue.metric}：登録目標 ${issue.targetText}】 ${issue.mentions.join(' ／ ')}`
                : '',
            )
            .join(''),
      );
      return;
    }

    const commitScope = captureSaveScope();
    if (!commitScope || commitScope.companyId !== companyId) {
      setCommitFinalStoryError('会社の読み込みが完了していないため、確定できません。読み込み完了後に、もう一度お試しください。');
      return;
    }

    setCommittingFinalStory(true);
    setCommittingStatus('全社戦略を確定・保存しています...');
    setCommitFinalStoryError(null);
    setCommitStage3Failed(false);
    setCommitSuccessful(false);

    try {
      const operationId = `commit_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      console.log('[Stage2Confirm] start', { operationId, editingStoryLen: editingStory.length });

      const finalStoryToSave = editingStory;

      // Step 1: STAGE3へ引き渡し（戦略展開ブリッジ生成）
      setCommittingStatus('STAGE3へ引き渡しています...');

      const draftDocumentEdits = documentEditsForView;
      const confirmedDocumentEdits = buildConfirmedDocumentEdits({
        edits: draftDocumentEdits ? { ...draftDocumentEdits, autoPilot: undefined } : undefined,
        aiGeneratedConclusion: stage2FinalGeneratedConclusion,
        assumptions: resolveStrategicAssumptions(
          draftDocumentEdits?.assumptions,
          buildStrategicAssumptions({
            swotSuggestions,
            swotData: documentSwotData,
            midtermStrategy: midtermView,
          }),
        ),
        confirmedAt: new Date().toISOString(),
      });

      let bridgeResult: any;
      try {
        bridgeResult = await aiFetchJson({ kind: 'stage2.bridge', label: 'STAGE3へ渡す戦略展開ブリッジを作成しています…' }, '/api/stage3/generate-strategy-bridge', {
          method: 'POST',
          json: {
            finalStoryFinal: finalStoryToSave,
            companyId,
            stage2FinalDocumentEdits: {
              ...mergeMidtermStrategyIntoDocumentEdits(confirmedDocumentEdits, midtermStrategy),
              generation: undefined, // 前回の編集内容は送らない
            },
          },
        });

        console.log('[Stage2Confirm] bridge generated', {
          operationId,
          keyThemesCount: bridgeResult?.keyThemes?.length ?? 0,
          hasStrategicCore: !!bridgeResult?.strategicCore,
        });
      } catch (bridgeErr: any) {
        console.error('[Stage2Confirm] bridge generation failed', { operationId, error: bridgeErr?.message });
        setCommitFinalStoryError(
          `STAGE3への引き渡しに失敗しました: ${bridgeErr?.message || 'unknown error'}`
        );
        setCommittingStatus(null);
        setCommittingFinalStory(false);
        return;
      }

      if (!isSaveScopeCurrent(commitScope)) {
        setCommitFinalStoryError('会社が切り替わったため、確定を中止しました。内容は保存されていません。');
        setCommittingStatus(null);
        setCommittingFinalStory(false);
        return;
      }

      // ★ 修正：strategyId を必須に
      const current = useStrategyStore.getState();
      if (!sameDocument(current.stage2FinalDocumentEdits, stage2FinalDocumentEdits)) {
        throw new Error('引き渡し中に戦略案が更新されたため、確定を中止しました。');
      }
      const strategyDataId = current.strategyId;

      if (!companyId || !strategyDataId) {
        throw new Error('strategyId / companyId が取得できないため保存できません。');
      }

      // Step 2: store を更新（dirty=true と version increment を明示）
      console.log('[Stage2Confirm] store set start', { operationId, strategyDataId });
      const beforeConfirm = useStrategyStore.getState() as any;
      const previousConfirmed = {
        finalStoryFinal: beforeConfirm.finalStoryFinal,
        finalStory: beforeConfirm.finalStory,
        finalStoryEdited: beforeConfirm.finalStoryEdited,
        stage3_strategy_bridge: beforeConfirm.stage3_strategy_bridge,
        stage2FinalDocumentEdits: beforeConfirm.stage2FinalDocumentEdits,
        midtermStrategy: beforeConfirm.midtermStrategy,
      };
      const restorePreviousConfirmed = () => {
        if (!isSaveScopeCurrent(commitScope)) return;
        useStrategyStore.setState({ ...previousConfirmed, dirty: true } as any);
      };
      useStrategyStore.setState((s: any) => ({
        ...s,
        finalStoryFinal: finalStoryToSave,
        finalStoryEdited: finalStoryToSave,
        finalStory: finalStoryToSave,
        stage3_strategy_bridge: bridgeResult,
        stage2FinalDocumentEdits: withMidtermSnapshot(confirmedDocumentEdits, s.midtermStrategy),
        midtermStrategy: mergeMidtermStrategyIntoDocumentEdits(confirmedDocumentEdits, s.midtermStrategy)?.midtermStrategy ?? s.midtermStrategy,
        dirty: true,
        version: (s.version ?? 0) + 1,
      }));
      console.log('[Stage2Confirm] store set done', { operationId });

      // Step 3: store.saveStrategyData 経由で保存（queue / dirty / force 制御を通す）
      setCommittingStatus('データベースに保存しています...');

      // ★ 修正：確定保存中と保存後10秒間は autosave を抑止
      const MANUAL_SAVE_FLAG_KEY = '__manual_saving_strategy__';
      const manualSaveFlag = {
        companyId,
        operationId,
        expiresAt: Date.now() + 10000, // 10秒間抑止
      };
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(MANUAL_SAVE_FLAG_KEY, JSON.stringify(manualSaveFlag));
          console.log('[Stage2Confirm] manual save flag set', { operationId, expiresAt: new Date(manualSaveFlag.expiresAt).toISOString() });
        }
      } catch (e) {
        console.warn('[Stage2Confirm] failed to set manual save flag:', e);
      }

      let savedToDb = false;
      try {
        // store.saveStrategyData に統一（queue / dirty / force 制御を通す）
        const saveResult = await useStrategyStore.getState().saveStrategyData({
          force: true,
          reason: 'stage2:confirmAndBridge',
        });

        if (!isSaveScopeCurrent(commitScope)) {
          throw new Error('会社が切り替わったため、確定結果の確認を中止しました。');
        }

        if (!saveResult || saveResult.ok !== true) {
          console.error('[Stage2Confirm] saveStrategyData failed', {
            operationId,
            reason: saveResult?.reason,
          });
          throw new Error(`DB save failed: ${saveResult?.reason || 'unknown error'}`);
        }
        savedToDb = true;

        // DB 再SELECT で保存確認（必須）
        setCommittingStatus('保存を確認しています...');

        const { getBrowserSupabase } = await import('@/utils/supabase/client');
        const supabase = getBrowserSupabase?.();

        if (!supabase) {
          throw new Error('Supabase client is not available.');
        }

        const { data: verifyResult, error: verifyError } = await supabase
          .from('strategy_data')
          .select('final_story_final, final_story, stage3_strategy_bridge, stage2_final_document_edits, swot_suggestions, updated_at, revision')
          .eq('company_id', companyId)
          .eq('id', strategyDataId)
          .maybeSingle();

        if (verifyError) {
          console.error('[Stage2Confirm] db verify error', {
            operationId,
            error: verifyError.message,
          });
          throw new Error(`DB verification failed: ${verifyError.message}`);
        }

        if (!verifyResult) {
          console.error('[Stage2Confirm] db verify failed: row not found', { operationId, strategyDataId });
          throw new Error('DB verification failed: strategy_data row not found.');
        }

        // ★ 修正：final_story_final と stage3_strategy_bridge の両方を検証
        if (!isSameStoryChapters(verifyResult.final_story_final, finalStoryToSave)) {
          throw new Error('DB verification failed: final_story_final does not match the confirmed story.');
        }

        if (confirmedDocumentEdits.generation && (
          !sameDocument(verifyResult.stage2_final_document_edits, confirmedDocumentEdits) ||
          !sameDocument(verifyResult.swot_suggestions?.midtermStrategy, confirmedDocumentEdits.midtermStrategy)
        )) throw new Error('本文と同じ生成世代の中計設計を確認できませんでした。');
        if (!verifyResult.stage3_strategy_bridge || verifyResult.stage3_strategy_bridge.generatedAt !== bridgeResult.generatedAt) {
          throw new Error('今回の戦略に対応する部門展開データを確認できませんでした。');
        }

        // ★ 修正：commitFinalStory() を削除（不要、すでに setState で final_story_final を設定）
        setStoryViewMode('final');

        // Step 5: 成功
        setCommitSuccessful(true);
        setCommittingStatus(null);
        console.log('[Stage2Confirm] complete', { operationId });

        // ★ 修正：verify 成功後に STAGE3へ遷移
        router.push('/cascade');
      } catch (saveErr: any) {
        console.error('[Stage2Confirm] saveStrategyData error', { operationId, savedToDb, error: saveErr?.message });
        if (savedToDb) {
          // DB には新しい版が保存済み。戻すと画面と DB が食い違い、次の保存で旧版に戻ってしまうため、画面は保持する
          setCommitFinalStoryError(
            `確定内容は保存されましたが、保存後の確認に失敗しました: ${saveErr?.message || 'unknown error'}。画面を再読み込みして、確定内容を確認してください。`,
          );
        } else {
          restorePreviousConfirmed();
          setCommitFinalStoryError(
            `保存に失敗しました: ${saveErr?.message || 'unknown error'}。確定は完了していません。直前の確定版を保持しています。`,
          );
        }
        setCommittingStatus(null);
        setCommittingFinalStory(false);
        return;
      }
    } catch (err: any) {
      console.error('[Stage2Confirm] unexpected error', { error: err?.message });
      setCommitFinalStoryError(err?.message || '処理に失敗しました');
      setCommittingStatus(null);
      setCommittingFinalStory(false);
    }
  }, [
    committingFinalStory, generatingFinal, pendingPlan, midtermView, documentEditsForView,
    editingStory,
    editingDocumentEdits,
    stage2FinalDocumentEdits,
    stage2FinalGeneratedConclusion,
    midtermStrategy,
    swotSuggestions,
    documentSwotData,
    documentIssues,
    companyId,
    strategyId,
    userId,
    router,
  ]);

  /* ★ STAGE3引き渡し再実行処理 */
  const handleRetryStage3Bridge = useCallback(async () => {
    if (committingFinalStory) return;

    const retryScope = captureSaveScope();
    if (!retryScope || retryScope.companyId !== companyId) {
      setCommitFinalStoryError('会社の読み込みが完了していないため、再実行できません。');
      return;
    }

    setCommittingFinalStory(true);
    setCommittingStatus('STAGE3への引き渡しを再実行しています...');
    setCommitFinalStoryError(null);

    try {
      // finalStoryFinalから最新の確定版を取得
      const latestFinalStory = finalStoryFinalRaw || editingStory;
      if (!latestFinalStory.length) {
        throw new Error('確定版ストーリーが見つかりません');
      }

      const bridgeDocumentEdits = mergeMidtermStrategyIntoDocumentEdits(
        toConfirmedEdits(stage2FinalDocumentEdits),
        midtermStrategy,
      );

      const bridgeResult = await aiFetchJson({ kind: 'stage2.bridge', label: 'STAGE3へ渡す戦略展開ブリッジを作成しています…' }, '/api/stage3/generate-strategy-bridge', {
        method: 'POST',
        json: {
          finalStoryFinal: latestFinalStory,
          companyId,
          stage2FinalDocumentEdits: bridgeDocumentEdits,
        },
      });

      if (!isSaveScopeCurrent(retryScope)) {
        setCommitFinalStoryError('会社が切り替わったため、再実行の結果を反映しませんでした。');
        setCommittingStatus(null);
        return;
      }

      console.log('[Stage2][bridge-retry] SUCCESS', bridgeResult);
      setCommitStage3Failed(false);
      setCommitSuccessful(true);
      setCommittingStatus(null);
    } catch (err: any) {
      console.error('[Stage2][bridge-retry] Error:', err);
      setCommitFinalStoryError(err?.message || 'STAGE3への引き渡しに失敗しました');
      setCommittingStatus(null);
    } finally {
      setCommittingFinalStory(false);
    }
  }, [
    committingFinalStory,
    finalStoryFinalRaw,
    editingStory,
    stage2FinalDocumentEdits,
    midtermStrategy,
    companyId,
  ]);

  // Guard
  if (!loading && issueBlocks.length === 0) {
    return (
      <main className="min-h-screen bg-gradient-to-b from-white to-slate-50/60 px-4 py-6 xl:dark:from-zinc-950 xl:dark:to-zinc-900">
        <div className="mx-auto max-w-2xl">
          <div className="rounded-2xl border border-zinc-200 bg-bluegray-mist xl:dark:bg-bluegray-deep/20 xl:dark:border-bluegray-deep p-8 text-center">
            <h2 className="text-xl font-bold text-gray-800 xl:dark:text-gray-200 mb-2">STAGE1で論点を生成してください</h2>
            <p className="text-gray-600 xl:dark:text-gray-400 mb-6">
              STAGE2を開始するには、まずSTAGE1で財務分析と論点の整理を行う必要があります。
            </p>
            <button
              onClick={() => router.push('/stage1')}
              className="inline-flex items-center gap-2 rounded-xl bg-accent-action px-6 py-3 font-semibold text-white hover:bg-accent-hover transition-colors"
            >
              ← STAGE1へ移動
            </button>
          </div>
        </div>
      </main>
    );
  }

  const canOpenDraft = issueBlocks.length > 0; // STAGE1論点は常に見せる
  const hasDraft = storyDraft.length > 0;
  const hasFinal = displayingStory.length > 0;
  const nextActionLine = autoPilotHandoff
    ? 'AutoPilotで最終戦略案を保存しました。STAGE3はこのたたき台をもとに作成します。'
    : stage2NextActionLine({
    hasDraft,
    hasFinal,
    committed: (finalStoryFinalRaw?.length ?? 0) > 0 && !hasUnconfirmedChanges,
    hasPendingDeepDive,
  });

  // ★ TASK 10-3: UI表示直前に field_check ログ（DEV限定）
  if (process.env.NEXT_PUBLIC_DEBUG_HYDRATE === '1') {
    console.log('[Stage2][ui_check]', {
      ceoIntentLen: ceoIntent?.length ?? 0,
      ceoIntentPreview: ceoIntent?.substring(0, 40) ?? 'empty',
      storyDraftLen: storyDraft?.length ?? 0,
      storyDraftChapters: storyDraft?.map((ch: StoryChapter, i: number) => `Ch${i}:${ch?.body?.length ?? 0}chars`) ?? [],
    });
  }

  return (
    <main className="min-h-screen bg-gradient-to-b from-white to-slate-50/60 xl:dark:from-zinc-950 xl:dark:to-zinc-900">
      {/* Header */}
      <header ref={pageTopRef} className="sticky top-0 z-10 bg-white/80 xl:dark:bg-zinc-900/80 backdrop-blur border-b border-black/5 xl:dark:border-white/5">
        <div className="max-w-6xl mx-auto px-4 md:px-6 py-4 flex items-center justify-between gap-6">
          <div className="flex-1">
            <h1 className="text-2xl font-bold tracking-tight text-gray-900 xl:dark:text-gray-100">
              STAGE2｜会社は何を目指すのか
            </h1>
            <div className="mt-1 text-sm font-medium text-gray-700 xl:dark:text-gray-300">
              全社戦略
            </div>
            <p className="mt-2 text-sm text-gray-600 xl:dark:text-gray-400">
              経営者の思いを、会社として目指す方向と重点テーマに変えます。
            </p>
          </div>
          <div className="flex items-center gap-4">
            <button
              onClick={handleOpenStrategy}
              className="rounded-xl border border-accent-action/40 bg-white px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft transition-colors"
              title="全社戦略書をプレビュー画面で確認・PDF出力できます"
            >
              戦略書プレビュー
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-4">
        <AiProcessingBar prefix="stage2." />
      </div>

      {loading && (
        <div className="flex items-center justify-center py-20">
          <div className="text-center">
            <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-gray-500">データを読み込んでいます...</p>
          </div>
        </div>
      )}

      {error && (
        <div className="max-w-6xl mx-auto px-4 md:px-6 py-4">
          <div className="bg-red-50 xl:dark:bg-red-900/20 border border-red-200 xl:dark:border-red-800 rounded-lg p-4 text-red-700 xl:dark:text-red-400">
            {error}
          </div>
        </div>
      )}

      {!loading && issueBlocks.length > 0 && (
        <>
          {/* Sticky StepperTabs */}
          <div className="sticky top-[56px] z-10 bg-white/90 xl:dark:bg-zinc-950/90 backdrop-blur-md border-b border-black/5 xl:dark:border-white/5">
            <div className="max-w-6xl mx-auto px-4 md:px-6 py-4">
              <StepperTabs
                activeTab={activeTab}
                onChange={setActiveTab}
                canOpenDraft={canOpenDraft}
                hasDraft={hasDraft}
                hasFinal={hasFinal}
                hasIssues={externalAnalysisCurrent}
              />

              {activeTab !== 'issues' && <p className="mt-3 rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent-ink">{nextActionLine}</p>}
            </div>
          </div>

          {/* Tab Content */}
          <div className="max-w-6xl mx-auto px-4 md:px-6 py-6 space-y-6">
            {/* 入力タグ：経営者の考えと自社情報 */}
            {activeTab === 'input' && (
              <ReadOnlyBlock readOnly={readOnly}>
              <div className="space-y-6">
                <CEOIntentSection />

                <div className="rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-6">
                  <MVVSection />
                </div>

                {/* ★ 業績目標セクション - MVV と SWOT の間に配置 */}
                <CompanyTargetsSection
                  companyTargets={companyTargets}
                  issueBlocks={issueBlocks}
                />

                <div className="rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-6">
                  <SWOTSection showExternal={false} />
                </div>

                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => void analyzeMarket()}
                    disabled={disabled || generatingOT || extendingOT || analyzingIssues}
                    className="px-8 py-4 rounded-xl bg-accent-action text-base font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-accent-hover transition-colors shadow-lg"
                  >
                    {generatingOT ? '分析中…' : '市場を分析する'}
                  </button>
                </div>

                {generateOTError && (
                  <div className="bg-red-50 xl:dark:bg-red-900/20 border border-red-200 xl:dark:border-red-800 rounded-lg p-3 text-sm text-red-700 xl:dark:text-red-400">
                    {generateOTError}
                  </div>
                )}
                {saveWarning && (
                  <div className="bg-amber-50 xl:dark:bg-amber-900/20 border border-amber-200 xl:dark:border-amber-800 rounded-lg p-3 text-sm text-amber-700 xl:dark:text-amber-400">
                    {saveWarning}
                  </div>
                )}
              </div>
              </ReadOnlyBlock>
            )}
            {activeTab === 'issues' && (
              <ReadOnlyBlock readOnly={readOnly}>
                <section data-ai-target="stage2.issues" className="space-y-5">
                  <h2 className="text-xl font-semibold">市場分析</h2>
                  {generatingOT && <p role="status">市場・競争環境・顧客ニーズを分析しています…</p>}
                  {generateOTError && <p role="alert" className="text-sm text-red-700">{generateOTError}</p>}
                  {externalAnalysisCurrent ? (
                    <>
                      <p className="text-sm text-zinc-700">全社戦略を考えるうえで重要な機会・脅威を選んでください。</p>
                      <SwotOpportunityPanel suggestions={swotSuggestions} locked={readOnly || disabled || analyzingIssues || generating || generatingOT} extending={extendingOT} extendMessage={extendMessage} extendError={extendError} onExtend={handleExtendOT} onAdd={addSwotCandidate} onRemove={handleRemoveCandidate} onEdit={editSwotCandidate} />
                      <details className="rounded-2xl border border-black/10 bg-white/70 p-4">
                        <summary className="cursor-pointer font-semibold">SWOT分析の全体を見る・編集する</summary>
                        <p className="my-2 text-xs text-zinc-600">{externalSearchNote(swotSuggestions?.diagnostics)}</p>
                        <SWOTSection />
                      </details>
                      <div className="flex justify-center">
                        <button type="button" onClick={() => void createFullStrategy()} disabled={disabled || generating || generatingOT || analyzingIssues || extendingOT} className="rounded-xl bg-accent-action px-8 py-4 font-semibold text-white disabled:opacity-50">
                          {analyzingIssues || generating ? '全社戦略を作成中…' : hasDraft ? '全社戦略のたたき台を作り直す' : '全社戦略のたたき台を作成する'}
                        </button>
                      </div>
                    </>
                  ) : !generatingOT && (
                    <button type="button" onClick={() => void analyzeMarket()} disabled={disabled || extendingOT} className="rounded-xl bg-accent-action px-8 py-4 font-semibold text-white disabled:opacity-50">市場を分析する</button>
                  )}
                  {issueAnalysisError && <p role="alert" className="text-sm text-red-700">{issueAnalysisError}</p>}
                  {generateError && <p role="alert" className="text-sm text-red-700">{generateError}</p>}
                </section>
              </ReadOnlyBlock>
            )}
            {/* DRAFTタグ：STAGE1論点（最大5件を第1章に内包）＋4章ストーリー＋深掘り議論（統合） */}
            <AiHighlightListener />
            {activeTab === 'draft' && (
              <ReadOnlyBlock readOnly={readOnly}>
              <div data-ai-target="stage2.draft" className="space-y-6">
                {displayedIssues.length > 0 && (
                  <div className="rounded-2xl border border-black/10 bg-white/70 p-6 shadow-sm">
                    <h2 className="text-xl font-semibold">全社戦略で検討する経営課題</h2>
                    <IssueTargetGap rows={financePL} confirmed={confirmedPLYears} targets={financialTargets} />
                    {displayedIssues.length ? displayedIssues.map((issue: any, index: number) => {
                      const original = rawIssueRows.find((row: any) => row.id === issue.id);
                      return (
                      <article key={issue.id} className="mt-4 border-t border-zinc-200 pt-4">
                        <div className="flex items-start gap-2">
                          <span className="pt-1 font-semibold text-accent-ink">{'①②③④⑤'[index] ?? String(index + 1)}</span>
                          <AutoResizeTextarea aria-label={`課題名 ${index + 1}`} minRows={1} maxRows={100} rows={1} className="w-full resize-none rounded-md border border-transparent bg-transparent p-1 font-semibold hover:border-zinc-300 focus:border-blue-500" value={issue.title} disabled={readOnly || disabled} onChange={(e) => updateIssueEdit(issue, 'title', e.target.value)} />
                        </div>
                        <AutoResizeTextarea aria-label={`${issue.title}の内容`} minRows={2} maxRows={200} rows={2} className="mt-1 w-full resize-none rounded-md border border-transparent bg-transparent p-1 text-sm leading-6 hover:border-zinc-300 focus:border-blue-500" value={issue.content} disabled={readOnly || disabled} onChange={(e) => updateIssueEdit(issue, 'content', e.target.value)} />
                        <details className="mt-2 text-sm leading-6">
                          <summary className="cursor-pointer text-accent-ink">この課題の背景と根拠</summary>
                          <dl className="mt-2 space-y-3 rounded-lg bg-zinc-50 p-4">
                            {[
                              ['重要な理由', issue.importance], ['業績への影響', issue.impact],
                              ['根拠', issue.evidence], ['クロスSWOTの示唆', issue.crossSwot],
                              ['確認したい仮説', issue.unknowns],
                            ].map(([label, value]) => value ? <div key={label}><dt className="font-semibold">{label}</dt><dd>{value}</dd></div> : null)}
                            {original && hasIssueEditDiff(original, issueEdits[issue.id]) && <div><dt className="font-semibold">編集前のAI案</dt><dd>{original.title}<br />{original.content}</dd></div>}
                          </dl>
                        </details>
                      </article>
                    ); }) : null}
                    {swotSuggestions?.issueAnalysis && <p className="text-xs text-gray-500">AIの分析案 · {new Date(swotSuggestions.issueAnalysis.generatedAt).toLocaleString('ja-JP')}</p>}
                    {issueAnalysisStale && <p role="status" className="mt-2 text-sm text-amber-700">市場分析タブから戦略案を作り直すと、最新の入力を反映できます。</p>}
                  </div>
                )}
                <DraftStoryPanel storyDraft={storyDraft} issueBlocks={issueBlocks} />

                {saveWarning && (
                  <div className="bg-amber-50 xl:dark:bg-amber-900/20 border border-amber-200 xl:dark:border-amber-800 rounded-lg p-3 text-sm text-amber-700 xl:dark:text-amber-400">
                    {saveWarning}
                  </div>
                )}

                {/* 深掘り（12問）を Draft タブに統合 */}
                <div className="my-2 border-t border-gray-200 xl:dark:border-gray-700" />

                <div className="rounded-2xl border border-black/10 bg-white/70 xl:dark:bg-white/5 shadow-sm backdrop-blur-md p-6">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-200">戦略を掘り下げるための議論のテーマ</h3>
                    <span className="text-sm text-gray-500 xl:dark:text-gray-400">※ 未入力でも最終生成できます</span>
                  </div>

                  <Questions12Section
                    answers12={answers12}
                    onUpdateAnswer={handleUpdateAnswer}
                    disabled={disabled}
                    companyName={companyName}
                    industry={industry}
                    businessContent={businessContent}
                    customerSegment={customerSegment}
                    strategyDataId={strategyId}
                    storyDraft={storyDraft}
                  />

                  <div className="mt-6 flex justify-center">
                    <button
                      onClick={() => handleGenerateFinal()}
                      disabled={disabled || !hasDraft || generatingFinal || committingFinalStory || storyEditMode}
                      className="px-8 py-4 rounded-xl bg-accent-action text-base font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-accent-hover transition-colors shadow-lg"
                    >
                      {generatingFinal ? '生成中...' : hasPendingDeepDive ? '深掘り回答を反映して経営戦略を生成' : '経営戦略を生成'}
                    </button>
                  </div>

                  {hasDraft && (
                    <p className="mt-3 text-sm text-gray-500 text-center">※ 12のディスカッションテーマは未入力でも生成できます（入力があるほど、内容は具体化されます）</p>
                  )}

                  {generateFinalError && (
                    <div className="mt-4 bg-red-50 xl:dark:bg-red-900/20 border border-red-200 xl:dark:border-red-800 rounded-lg p-3 text-sm text-red-700 xl:dark:text-red-400">
                      {generateFinalError}
                    </div>
                  )}
                </div>
              </div>
              </ReadOnlyBlock>
            )}
{/* 最終タグ：最終ストーリー */}
            {activeTab === 'final' && (
              <ReadOnlyBlock readOnly={readOnly}>
              <div data-ai-target="stage2.final" className="space-y-6">
                <StoryConsultFocus
                  focus={buildFinalDocumentConsultFocus({
                    editing: storyEditMode,
                    chapters: storyEditMode ? editingStory : displayingStory,
                    conclusion: resolveConclusion(documentEditsForView?.conclusion, stage2FinalGeneratedConclusion),
                    finalized: !!(finalStoryFinalRaw && finalStoryFinalRaw.length > 0) && !hasUnconfirmedChanges,
                    saved: inputSaved,
                    lastEdited: lastEditedDoc,
                  })}
                />
                {displayingStory.length > 0 ? (
                  <>
                    {/* ★ ステータスバッジ + 表示モード切替 */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      {autoPilotHandoff && storyViewMode !== 'final' ? (
                        <div className="inline-block rounded-lg border border-accent/20 bg-accent-soft px-4 py-2">
                          <p className="text-sm font-medium text-accent-ink">AutoPilot最終戦略案（検討用）</p>
                        </div>
                      ) : finalStoryFinalRaw && finalStoryFinalRaw.length > 0 && hasUnconfirmedChanges ? (
                        <div className="inline-block bg-amber-100 xl:dark:bg-amber-900/30 border border-amber-300 xl:dark:border-amber-700 rounded-lg px-4 py-2">
                          <p className="text-sm font-medium text-amber-700 xl:dark:text-amber-300">⚠️ 変更内容は未確定です（確定版は変更されていません。「確定」を押すと確定版に反映されます）</p>
                        </div>
                      ) : finalStoryFinalRaw && finalStoryFinalRaw.length > 0 ? (
                        <div className="inline-block bg-success-soft xl:dark:bg-success/30 border border-success/40 xl:dark:border-success/60 rounded-lg px-4 py-2">
                          <p className="text-sm font-medium text-success xl:dark:text-accent-soft">✓ 確定済み</p>
                        </div>
                      ) : (finalStoryDraftRaw && finalStoryDraftRaw.length > 0 && !finalStoryFinalRaw?.length) ? (
                        <div className="inline-block bg-amber-100 xl:dark:bg-amber-900/30 border border-amber-300 xl:dark:border-amber-700 rounded-lg px-4 py-2">
                          <p className="text-sm font-medium text-amber-700 xl:dark:text-amber-300">⚠️ 未確定（「確定」ボタンを押してください）</p>
                        </div>
                      ) : (
                        <span />
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          disabled={generatingFinal || committingFinalStory}
                          onClick={() => {
                            if (!storyEditMode) {
                              setEditingDocumentEdits(stage2FinalDocumentEdits);
                              setLastEditedDoc(null);
                            }
                            setStoryEditMode((v) => !v);
                          }}
                          className="rounded-xl border border-accent-action/40 bg-white px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft transition-colors"
                        >
                          {storyEditMode ? 'ドキュメント表示に戻る' : '本文を編集する'}
                        </button>
                      )}
                    </div>

                    <DocumentCheckNotice issues={documentIssues} />
                    {pendingPlan && !generatingFinal && (
                      <p role="status" className="text-sm text-amber-800">
                        本文は保存済みです。今回の結論と中計設計がそろうまで確定できません。
                        {!readOnly && <button type="button" className="ml-2 underline" disabled={storyEditMode || disabled}
                          onClick={() => handleGenerateFinal(true)}>結論と中計のみ再生成</button>}
                      </p>
                    )}

                    {
                      /* ★ StrategyStoryPreview は表示・編集両モードで表示 */
                      <div className="space-y-8">
                        {/* ★ STEP12: 戦略書プレビュー内で、結論直後に数値目標を表示 */}
                        <StrategyStoryPreview
                          story={editingStory.length > 0 ? editingStory : displayingStory}
                          finalized={!!(finalStoryFinalRaw && finalStoryFinalRaw.length > 0) && !hasUnconfirmedChanges}
                          companyName={companyName}
                          midtermStrategy={midtermView}
                          midtermCandidates={midtermCandidates}
                          financialTargets={financialTargets}
                          swotSuggestions={swotSuggestions}
                          swotData={documentSwotData}
                          conclusionDraft={documentEditsForView?.conclusion}
                          assumptionsDraft={documentEditsForView?.assumptions}
                          aiGeneratedConclusion={stage2FinalGeneratedConclusion}
                          isEditMode={storyEditMode}
                          onConclusionChange={(conclusion) => {
                            setLastEditedDoc({ kind: 'conclusion' });
                            setEditingDocumentEdits({ ...documentEditsForView, conclusion });
                          }}
                          onAssumptionsChange={(assumptions) => {
                            setLastEditedDoc(null);
                            setEditingDocumentEdits({ ...documentEditsForView, assumptions });
                          }}
                          onMidtermStrategyChange={(patch) => {
                            setLastEditedDoc(null);
                            setEditingDocumentEdits(applyMidtermPatch(documentEditsForView, patch));
                          }}
                        />
                      </div>
                    }

                    {storyEditMode && (
                      /* ★ 4章の編集UI（従来どおり） */
                      <div className="space-y-6">
                        {editingStory.map((chapter, chapterIndex) => (
                          <div key={chapterIndex} className="border border-gray-200 xl:dark:border-gray-700 rounded-lg p-6 bg-white xl:dark:bg-gray-800">
                            {/* 章タイトル */}
                            <h3 className="text-lg font-semibold text-gray-800 xl:dark:text-gray-100 mb-4">{chapter.title}</h3>

                            {/* Textarea */}
                            <AutoResizeTextarea
                              readOnly={readOnly}
                              value={editingStory[chapterIndex]?.body ?? ''}
                              onChange={(e) => {
                                const updated = [...editingStory];
                                if (updated[chapterIndex]) {
                                  updated[chapterIndex] = { ...updated[chapterIndex], body: e.target.value };
                                }
                                setEditingStory(updated);
                                setLastEditedDoc({ kind: 'chapter', index: chapterIndex });
                              }}
                              className="w-full p-3 border border-gray-300 xl:dark:border-gray-600 rounded-lg bg-white xl:dark:bg-gray-700 text-gray-800 xl:dark:text-gray-100 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                              placeholder={`${chapter.title}の本文を入力...`}
                              minRows={8}
                              maxRows={36}
                            />

                            {/* 文字数カウンタ */}
                            <div className="mt-2 text-xs text-gray-500 xl:dark:text-gray-400">
                              {(editingStory[chapterIndex]?.body ?? '').length} 文字
                              <span className="ml-2 text-gray-400">（推奨: 700-1200 文字）</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* ★ STEP11: Actions エリア */}
                    <div className="mt-12 pt-8 border-t border-slate-200">
                      <h3 className="text-sm font-bold text-slate-700 text-center mb-6 uppercase tracking-wider">
                        Actions
                      </h3>

                      {/* 編集・保存・破棄ボタン */}
                      <div className="flex gap-3 justify-center mb-6">
                        {/* 保存（下書き保存）：編集モード時のみ */}
                        {storyEditMode && (
                        <button
                          disabled={disabled}
                          onClick={async () => {
                            const latestDocumentEdits = editingDocumentEdits;
                            const saveScope = captureSaveScope();

                            const mergedDocumentEdits = withStoredConfirmedRecord(
                              withMidtermSnapshot(latestDocumentEdits, midtermStrategy),
                              useStrategyStore.getState().stage2FinalDocumentEdits,
                            );
                            const userEdits = mergedDocumentEdits ? { ...mergedDocumentEdits, autoPilot: undefined } : undefined;
                            const savedDocumentEdits =
                              (finalStoryFinalRaw?.length ?? 0) > 0
                                ? markDraftChanged(userEdits, new Date().toISOString())
                                : userEdits;

                            setFinalStoryEdited(editingStory);
                            setStage2FinalDocumentEdits(savedDocumentEdits);

                            const storeState = useStrategyStore.getState() as any;

                            const savePayload = buildSavePayload(storeState);

                            console.log('[Stage2][docEdits][manual-save-before]', {
                              latestDocumentEdits,
                              payloadDocEdits: savePayload.stage2FinalDocumentEdits,
                            });

                            if (!saveScope) {
                              console.warn('[Stage2][docEdits] 会社・戦略が未確定のため保存を省略しました');
                              return;
                            }
                            const saveResult = await runInSaveScope(saveScope, () =>
                              saveWithAudit(savePayload, saveScope.userId, saveScope.companyId, stage2SaveRevision(storeState), {}, 'stage2:saveFinalDocumentEdits'),
                            );
                            if (saveResult === SAVE_SCOPE_CHANGED || !isSaveScopeCurrent(saveScope)) return;

                            if (!saveResult.error) {
                              if (typeof saveResult.data?.revision !== 'number' ||
                                  !sameDocument(saveResult.data.stage2FinalDocumentEdits, storeState.stage2FinalDocumentEdits) ||
                                  !isSameStoryChapters(saveResult.data.finalStoryEdited, editingStory)) {
                                setSaveWarning('編集内容の保存結果を確認できませんでした。');
                                return;
                              }
                              useStrategyStore.getState().markSavedPayload(savePayload, saveResult.data.revision);
                              useStrategyStore.getState().settleDirtyIfSaved();
                            }
                            if (saveResult.error) {
                              console.error('[Stage2][docEdits][manual-save-failed]', saveResult.error);
                              setSaveWarning(stage2ConflictMessage(saveResult.error) ?? '保存できませんでした。編集内容は画面に残っています。もう一度保存してください。');
                              return;
                            }

                            setStoryViewMode('edited');
                            setStoryEditMode(false);
                          }}
                          className="rounded-xl border border-accent-action/40 bg-white px-6 py-3 text-sm font-semibold text-accent-ink hover:bg-accent-soft transition-colors disabled:opacity-50"
                        >
                          保存
                        </button>
                        )}

                        {/* 確定＆STAGE3引き渡し */}
                        <div className="flex flex-col gap-2">
                          <p className="text-xs text-accent-ink bg-accent-soft px-3 py-2 rounded">
                            この内容を全社戦略として確定し、事業・部門別戦略の設計に引き渡します。
                          </p>
                          {/* 処理ステータスメッセージ */}
                          {committingFinalStory && (
                            <div className="text-sm text-blue-700 xl:dark:text-blue-300 bg-blue-50 xl:dark:bg-blue-900/30 px-3 py-2 rounded">
                              {committingStatus || '全社戦略を確定・引き渡し中...'}
                            </div>
                          )}
                          {commitFinalStoryError && (
                            <div className="text-sm text-red-700 xl:dark:text-red-300 bg-red-50 xl:dark:bg-red-900/30 px-3 py-2 rounded">
                              {commitFinalStoryError}
                              {commitStage3Failed && (
                                <>
                                  <p className="mt-2 text-xs">全社戦略は確定・保存されましたが、STAGE3への引き渡しに失敗しました。</p>
                                  <button
                                    type="button"
                                    onClick={handleRetryStage3Bridge}
                                    className="mt-2 rounded-lg bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-soft/70 transition-colors"
                                  >
                                    STAGE3への引き渡しを再実行
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                          {commitSuccessful && (
                            <div className="text-sm text-success xl:dark:text-accent-soft bg-success-soft xl:dark:bg-success/30 px-3 py-2 rounded">
                              ✓ 全社戦略を確定し、STAGE3へ引き渡しました。
                              <div className="mt-3 flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => router.push('/cascade')}
                                  className="rounded-xl border border-accent-action/40 bg-white px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-soft transition-colors"
                                >
                                  STAGE3で部門別設計へ進む
                                </button>
                              </div>
                            </div>
                          )}
                          <button
                            data-ai-target="stage2.commit"
                            disabled={disabled || generatingFinal || pendingPlan || committingFinalStory || commitSuccessful}
                            onClick={handleCommitAndBridge}
                            className="px-6 py-3 rounded-xl bg-accent-action text-sm font-semibold text-white hover:bg-accent-hover transition-colors shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {committingFinalStory ? committingStatus || '処理中...' : commitSuccessful ? '完了' : '全社戦略を確定し、STAGE3へ引き渡す'}
                          </button>
                        </div>

                        {/* 破棄（編集を戻す）：編集モード時のみ */}
                        {storyEditMode && (
                        <button
                          disabled={disabled}
                          onClick={() => {
                            if (process.env.NEXT_PUBLIC_DEBUG_HYDRATE === '1') {
                              console.log('[diag][button][discard]', {
                                usingVersion: finalStoryFinalRaw?.length ? 'final' : finalStoryDraftRaw?.length ? 'draft' : 'none',
                                beforeEditingLen: editingStory.length,
                                afterEditingLen: (finalStoryFinalRaw ?? finalStoryDraftRaw ?? []).length,
                                action: 'setEditingStory (reset to draft/final)',
                              });
                            }
                            setEditingStory(displayingStory);
                            setEditingDocumentEdits(stage2FinalDocumentEdits);
                            setStoryViewMode('auto');
                          }}
                          className="px-6 py-3 rounded-lg bg-slate-400 text-white text-sm font-medium hover:bg-slate-500 transition-colors shadow-md disabled:opacity-50"
                        >
                          破棄
                        </button>
                        )}
                      </div>

                      {/* 再生成ボタン */}
                      <div className="flex justify-center mb-4">
                        <button
                          disabled={disabled || !hasDraft || generatingFinal || committingFinalStory || storyEditMode}
                          onClick={() => handleGenerateFinal()}
                          className="rounded-xl border border-accent-action/40 bg-white px-8 py-3 text-sm font-semibold text-accent-ink disabled:opacity-50 disabled:cursor-not-allowed hover:bg-accent-soft transition-colors"
                        >
                          {generatingFinal ? '生成中...' : hasPendingDeepDive ? '深掘り回答を反映して経営戦略を再生成' : '経営戦略を再生成'}
                        </button>
                      </div>

                      <p className="text-xs text-slate-500 text-center leading-relaxed">
                        ※ 再生成すると下書きが更新され、編集版は保持されます
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="rounded-2xl border border-dashed border-gray-300 xl:dark:border-gray-600 bg-gray-50/50 xl:dark:bg-gray-800/50 p-8 text-center">
                    <h4 className="text-base font-medium text-gray-600 xl:dark:text-gray-400 mb-2">社員に伝えたい「経営の意図」（未生成）</h4>
                    <p className="text-sm text-gray-400 xl:dark:text-gray-500">
                      「勝ち筋」タブで「経営戦略を生成」を実行してください（12のディスカッションテーマは未回答でもOKです）
                    </p>
                  </div>
                )}

                {/* ★中計設計は StrategyStoryPreview 内に統合済（上部の戦略書プレビューで表示）*/}

                {generateFinalError && (
                  <div className="bg-red-50 xl:dark:bg-red-900/20 border border-red-200 xl:dark:border-red-800 rounded-lg p-3 text-sm text-red-700 xl:dark:text-red-400">
                    {generateFinalError}
                  </div>
                )}
              </div>
              </ReadOnlyBlock>
            )}
          </div>
        </>
      )}
    </main>
  );
}

export default function Stage2Page() {
  const isAdmin = useUserStore((s) => s.isAdmin);
  // ★ STAGE2 仕様: edit は Admin のみ、Manager は review のみ
  const canEdit = isAdmin;

  return (
    <StrategyGuard mode="view">
      <Stage2PageContent readOnly={!canEdit} disabled={!canEdit} />
    </StrategyGuard>
  );
}

function IssueTargetGap({ rows, confirmed, targets }: {
  rows: readonly { year: number; revenue?: number; operatingIncome?: number }[];
  confirmed?: readonly number[];
  targets: ReturnType<typeof pickFinancialTargets>;
}) {
  const latest = rows.filter(r => Number.isFinite(r?.year) && (Number.isFinite(r.revenue) || Number.isFinite(r.operatingIncome)))
    .sort((a, b) => b.year - a.year)[0];
  const { revenue, operatingProfit } = targets;
  if (!latest || (!revenue && !operatingProfit)) return null;
  const yen = confirmed?.includes(latest.year);
  const scale: Record<string, number> = { 円: 1, 千円: 1000, 万円: 10000, 百万円: 1000000, 億円: 100000000 };
  const fmt = (n: number) => n.toLocaleString('ja-JP', { maximumFractionDigits: 3 });
  const line = (label: string, actual: number | undefined, goal: typeof revenue) => {
    if (!goal) return null;
    const unit = goal.unit.trim();
    const factor = scale[unit];
    const current = yen && Number.isFinite(factor) && actual != null && Number.isFinite(actual) ? actual / factor : undefined;
    const delta = current == null ? undefined : goal.base - current;
    return <tr key={label} className="border-t border-zinc-200">
      <th scope="row" className="py-2 text-left font-medium">{label}</th>
      <td>{current == null ? '—' : fmt(current) + unit}</td>
      <td>{goal.dueYear ? goal.dueYear + '年度 ' : ''}{fmt(goal.base)}{unit}</td>
      <td>{delta == null ? '—' : (delta > 0 ? '+' : '') + fmt(delta) + unit}</td>
    </tr>;
  };
  const margin = (sales?: number, profit?: number) => sales != null && sales > 0 && profit != null && Number.isFinite(profit) ? profit / sales * 100 : undefined;
  const actualRate = margin(latest.revenue, latest.operatingIncome);
  const goalRate = revenue && operatingProfit && revenue.dueYear && revenue.dueYear === operatingProfit.dueYear
    ? margin(revenue.base * scale[revenue.unit.trim()], operatingProfit.base * scale[operatingProfit.unit.trim()]) : undefined;
  return <div className="my-4 overflow-x-auto rounded-lg bg-zinc-50 p-3">
    <table className="w-full text-right text-sm">
      <thead><tr><th className="pb-2 text-left">業績目標との差</th><th>{latest.year}年度実績</th><th>目標</th><th>目標 − 実績</th></tr></thead>
      <tbody>
        {line('売上高', latest.revenue, revenue)}
        {line('営業利益', latest.operatingIncome, operatingProfit)}
        {actualRate != null && goalRate != null && <tr className="border-t border-zinc-200">
          <th scope="row" className="py-2 text-left font-medium">営業利益率</th>
          <td>{actualRate.toFixed(2)}%</td><td>{goalRate.toFixed(2)}%</td>
          <td>{(goalRate - actualRate).toFixed(2)}pt</td>
        </tr>}
      </tbody>
    </table>
    {!yen && <p className="text-xs text-zinc-600">実績の金額単位が未確認のため、金額の比較は省略しています。</p>}
  </div>;
}

function externalSearchNote(diagnostics: unknown) {
  const d = diagnostics as { issueWebStatus?: string; issueSearchCalls?: number } | undefined;
  if (!d?.issueWebStatus) return null;
  if (d.issueWebStatus === 'disabled') return 'Web検索は設定で無効です。';
  if (d.issueWebStatus === 'completed' && Number(d.issueSearchCalls) > 0) return 'Web検索を実施しました。各情報の出典と確認状況は詳細で確認できます。';
  return '今回の分析にはWeb検索の結果を利用できませんでした。';
}

function describeDraftHttpError(error: AuthFetchError) {
  let body: { stage?: unknown; details?: { errorStatus?: unknown } } | undefined;
  try {
    body = JSON.parse(error.bodyText ?? '');
  } catch {
    // A proxy can return a non-JSON error response.
  }
  const stage = typeof body?.stage === 'string' && /^[a-z0-9-]{1,48}$/.test(body.stage) ? body.stage : undefined;
  const providerStatus = typeof body?.details?.errorStatus === 'number' ? body.details.errorStatus : undefined;
  const messages: Record<string, string> = {
    'openai-failed': 'AIサービスの呼び出しに失敗しました。',
    'openai-timeout': 'AIサービスの応答が時間内に届きませんでした。',
    'invalid-output': 'AIの回答に、必要な章または戦略候補が揃いませんでした。',
    'json-parse-failed': 'AIの回答を読み取れませんでした。',
  };
  const message = (stage ? messages[stage] : undefined) ??
    (error.status === 502 ? '戦略生成サービスから正常な応答が届きませんでした。' : 'たたき台の生成に失敗しました。');
  const reference = [stage, error.status ? `HTTP ${error.status}` : undefined, providerStatus ? `AI HTTP ${providerStatus}` : undefined].filter(Boolean).join(' / ');
  return { message: reference ? `${message}（${reference}）` : message, diagnostic: { stage, httpStatus: error.status, providerStatus } };
}
