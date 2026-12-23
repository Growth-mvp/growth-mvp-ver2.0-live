'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, CheckCircle2, FileText, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { authFetchJson, AuthFetchError } from '@/utils/authFetch';
import {
  ADJUSTMENT_KIND_LABEL,
  PROPOSAL_ITEM_LABEL,
  departmentKeyOf,
  displayTextOf,
  internalIdNamesOf,
  withAdjustmentEdit,
  type AdjustmentCandidate,
  type AdjustmentProposal,
  type DialogueResult,
  type ProjectChangeFields,
  type ProjectChangeProposal,
} from '@/lib/cascade/stage3Adjustment';
import { DEPT_PROPOSAL_ITEMS, currentItemValues, type DeptProposal, type DeptProposalItem } from '@/lib/cascade/stage3Candidates';
import {
  draftDepartmentsFrom,
  keepRegeneratedCandidates,
  newProjectCandidatesFrom,
  projectProposalsAfterRegeneration,
  projectSelectionsFrom,
  selectionsFrom,
} from '@/lib/cascade/stage3Draft';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import {
  departmentDeleteBlockers,
  addManualProject,
  editCandidateProject,
  generationBlockerOf,
  pruneWorkspaceForDepartment,
  validateDepartmentName,
} from '@/lib/cascade/departmentManagement';
import {
  emptyWorkspaceState,
  latestDraft,
  MAX_DRAFTS,
  type ProjectSelection,
  type Selection,
  type StrategyDraft,
  type WorkspaceState,
} from '@/lib/cascade/stage3StrategyBook';
import type { Department } from '@/types/strategy';
import { StrategyBookDocument, type DocProject, type SectionEdit, type StrategyDocumentProps, type TextItemKey } from '@/components/stage3/StrategyBookDocument';
import { projectDetailOf, type DraftProjectInput } from '@/lib/cascade/stage3ProjectDetail';
import {
  analysisBlockerOf,
  carryJudgmentsToCandidates,
  decideVerificationCandidate,
  judgmentBlockerOf,
  judgmentSummaryOf,
  markAnalysisOutdatedIfPlanChanged,
  verificationActionable,
  rejectUndecidedCandidates,
  rejectUndecidedVerifications,
  verificationIssueKey,
  verificationDecisionOf,
  verificationUndecidedCount,
} from '@/lib/cascade/stage3Judgments';
import { MAX_CANDIDATES } from '@/lib/cascade/stage3Adjustment';
import { AiStalledNotice } from '@/components/ui/AiProcessingStatus';
import { beginAiProcess, endAiProcess } from '@/store/aiProcessingStore';
import { confirmedJudgmentOf } from '@/lib/cascade/stage3ConfirmedJudgments';
import { replayDecisions, settleSentDecisions, type DecisionEntry } from '@/lib/cascade/stage3DecisionQueue';
import {
  adjustmentDepartmentCountOf,
  departmentWorkBlockerOf,
  departmentWorkGapsOf,
  adoptedOutsideScopeBlockerOf,
  scopeEmptyBlockerOf,
  unwrittenStrategyBlockerOf,
} from '@/lib/cascade/stage3Scope';
import { confirmedDepartmentKeysOf, outsideScopeNamesOf, scopeKeySetOf, touchesScope } from '@/lib/cascade/stage3DepartmentScope';
import type { SettleCounts } from '@/lib/cascade/stage3Settle';
import { projectTextOf } from '@/lib/cascade/stage3Confirm';
import {
  planBasisKey,
  responseStillApplies,
  verificationFor,
  workspaceSignature,
  stableIdText,
  type ProjectProposal,
  type ProjectTextFields,
  type ProjectEdit,
  type Verification,
} from '@/lib/cascade/stage3StrategyBook';
import { EditableBlock } from '@/components/okr/execution-plan/PlanDocument';
import { PLAN_DOC_CSS } from '@/components/okr/execution-plan/planDocStyles';
import { useConsultFocus } from '@/hooks/useConsultFocus';
import type { ConsultFocus } from '@/lib/consult/consultFocus';
import { useStage3CommandStore } from '@/lib/aiOperations/stage3Command';
import { notifyCompanionProgressChanged } from '@/lib/companion/companionProgressClient';

type AnyRecord = Record<string, unknown>;
type TextDraft = Partial<Record<TextItemKey, string>>;

const ALL_TEXT_KEYS: TextItemKey[] = [
  'mission',
  'missionDescription',
  'currentPosition',
  'strategicRole',
  'keyIssues',
  'intraCollab',
  'interCollab',
  'alignmentRiskPoints',
  'reviewSummary',
  'stopList',
  'riskNotes',
];

const TEXT_SPECS: Record<TextItemKey, { item: DeptProposalItem; lines: boolean }> = {
  mission: { item: 'mission', lines: false },
  missionDescription: { item: 'missionDescription', lines: false },
  currentPosition: { item: 'currentPosition', lines: false },
  strategicRole: { item: 'strategicRole', lines: false },
  keyIssues: { item: 'keyIssues', lines: true },
  intraCollab: { item: 'collab', lines: true },
  interCollab: { item: 'collab', lines: true },
  alignmentRiskPoints: { item: 'alignmentRiskPoints', lines: true },
  reviewSummary: { item: 'reviewSummary', lines: true },
  stopList: { item: 'stopList', lines: true },
  riskNotes: { item: 'riskNotes', lines: true },
};

const TEXT_LABEL: Record<TextItemKey, string> = {
  mission: '事業・部門の使命',
  missionDescription: '概要・仮説',
  currentPosition: '現在の位置づけ',
  strategicRole: '全社戦略における役割',
  keyIssues: '重点課題と勝ち筋',
  intraCollab: '事業内・部門内の連携',
  interCollab: '他の事業・部門との連携',
  alignmentRiskPoints: '認識のズレが起きやすいポイント',
  reviewSummary: '再考ポイント・部門横断論点',
  stopList: '停止事項',
  riskNotes: 'リスク注記',
};

const textDraftOf = (doc: StrategyDocumentProps | null): TextDraft =>
  Object.fromEntries(ALL_TEXT_KEYS.map((k) => [k, (doc?.texts[k] ?? []).join('\n')]));

type ProjectTextDraft = { title: string; reason: string; hypothesis: string; description: string };

const projectDraftOf = (p: DocProject): ProjectTextDraft => ({
  title: p.title,
  reason: p.purpose ?? '',
  hypothesis: p.hypothesis ?? '',
  description: p.summary ?? '',
});

/** 編集対象になる、正式データのプロジェクト（計画から外す予定のものは除く）の下書き */
const editableProjectDraftsOf = (doc: StrategyDocumentProps | null): Record<string, ProjectTextDraft> =>
  Object.fromEntries(
    (doc?.projects ?? [])
      .filter((p) => p.id && !p.removed && p.origin === 'official')
      .map((p) => [p.id as string, projectDraftOf(p)]),
  );

const sameFields = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type StrategyBookGenerateResult = { projects: AnyRecord[]; proposals: DeptProposal[] };

export type StrategyBookGate =
  | { ok: true; companyId: string; strategyId: string; revision: number }
  | { ok: false; reason: string };

interface StrategyBookDeskProps {
  departments: Department[];
  canEdit: boolean;
  canManageDepartments: boolean;
  getWriteGate: () => StrategyBookGate;
  /** 読み取り専用の企業・戦略スコープ。store復元完了後に親から渡す。 */
  readCompanyId: string | null;
  readStrategyId: string | null;
  handoffInput?: { title: string; purpose: string } | null;
  handoffDepartment?: string | null;
  generateDepartment: (index: number, mode: 'draft' | 'regen') => Promise<StrategyBookGenerateResult | null | undefined | void>;
  /** 再生成の前に、未保存の回答を保存する。保存できなければ再生成しない。 */
  prepareRegeneration?: (index: number) => Promise<{ ok: true } | { ok: false; message: string }>;
  renderSixQuestions: (index: number, registerFlush: (flush: (() => void) | null) => void) => ReactNode;
  onConfirmed: () => Promise<void> | void;
  onExportDepartment: (name: string, options: { confirmedAt?: string; working?: StrategyDocumentProps }) => Promise<void>;
  onAddDepartment: (name: string, mission: string) => Promise<boolean>;
  onRenameDepartment: (index: number, name: string) => Promise<boolean>;
  onDeleteDepartment: (index: number) => Promise<boolean>;
  /** 旧ページからの互換プロパティ。新STAGE3では財務表を表示しない。 */
  financeInfo?: ReactNode;
}

type Stage2View =
  | { status: 'loading' }
  | { status: 'confirmed'; companyStrategy: string }
  | { status: 'not_confirmed' }
  | { status: 'story_missing' }
  | { status: 'error'; message: string };

type StateResponse = {
  ok: true;
  version: number;
  state: WorkspaceState;
  legacySettled: SettleCounts;
  revision: number;
  stage2Status: 'confirmed' | 'not_confirmed' | 'story_missing';
  companyStrategy: string | null;
};
type FailedStateBody = {
  ok: false;
  error: string;
  stage2Status?: 'confirmed' | 'not_confirmed' | 'story_missing';
  companyStrategy?: string | null;
  departmentName?: string;
  item?: string;
};
type SaveResponse = { ok: true; version: number };
type AnalyzeResponse = {
  ok: true;
  revision: number;
  candidates: AdjustmentCandidate[];
  rejectedCandidates: number;
  rejectedReferences: number;
};
type RegenerateResponse = {
  ok: true;
  departments: Array<{ departmentKey: string; departmentName: string; proposals: DeptProposal[] }>;
  rejectedDepartments: number;
  projects: ProjectChangeProposal[];
  rejectedProjects: number;
};
type VerifyResponse = {
  ok: true;
  persisted: boolean;
  workspaceVersion: number;
  state: WorkspaceState | null;
  verification: Verification;
};
type ConfirmResponse = { ok: true; revision: number; version: number; appliedCount: number; adoptedProjectIds: string[] };

const ERROR_MESSAGE: Record<string, string> = {
  unauthorized: '認証できませんでした。再ログインしてください。',
  forbidden: 'この会社・戦略を利用する権限がありません。',
  strategy_mismatch: '対象の戦略を確認できませんでした。画面を再読み込みしてください。',
  workspace_table_missing:
    '作業データの保存先（stage3_strategy_books）が未適用のため、保存できません。STAGE2の確定状態とは無関係です。管理者に確認してください。',
  workspace_unavailable: '作業データを読み込めませんでした（保存先に接続できません）。時間をおいて再度お試しください。',
  stage2_not_confirmed: '全社戦略（STAGE2）が確定されていません。STAGE2で確定してから進めてください。',
  stage2_story_missing: 'STAGE2は確定されていますが、確定版の本文が保存されていません。STAGE2で確定し直してください。',
  unverifiable_departments: '部門データを確認できませんでした。',
  insufficient_departments: '行動計画が2つ以上の部門にないため、部門間の調整対象はありません。',
  department_work_pending: '他の事業・部門の戦略書の作成や、プロジェクトの採否が残っています。残りを終えてから確定してください。',
  invalid_candidates: '調整候補が古くなっています。分析し直してください。',
  invalid_dialogue: '話し合いの結果の内容を確認してください。',
  invalid_state: '作業内容を保存できる形で確認できませんでした。',
  workspace_mismatch: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  version_conflict: '別の操作で作業内容が更新されました。画面を再読み込みしてください。',
  revision_changed: '他の利用者が計画を更新しました。画面を再読み込みしてから、もう一度お試しください。',
  draft_version_mismatch: '参照した草案の版が古くなりました。画面を再読み込みしてください。',
  upstream_unparseable: 'AIの出力を読み取れませんでした。もう一度お試しください。',
  confirmed_with_pending: '未判断の変更案が残っています。反映するか、保留・反映しないを選んでください。',
  project_edit_conflict:
    '同じ計画を戦略書で編集しているか、計画から外す予定のため、変更候補を採用できません。どちらかを取り消してから、もう一度お試しください。',
  project_proposal_duplicated: '同じ計画への変更候補が重複しています。画面を再読み込みしてください。',
  confirmed_with_undecided_candidate: '未判断の調整候補が残っています。採用・保留・不採用のいずれかを選んでください。',
  analysis_required: '部門間の調整がまだ分析されていないため、確定できません。「部門間の調整」で計画案を分析してから、確定してください。',
  analysis_outdated: '分析の後に戦略書やプロジェクトが変わったため、確定できません。「部門間の調整」で計画案を分析し直してから、確定してください。',
  verification_required: '調整後の計画の再検証がまだです。確定する前に、再検証してください。',
  verification_outdated: '採用・編集の後に計画が変わったため、再検証の結果が古くなっています。確定する前に、再検証してください。',
  verification_undecided: '再検証で見つかった重複・不整合の候補に、採用するか・採用しないかの判断が残っています。判断してから確定してください。',
  already_confirmed: 'この内容はすでに確定済みです。',
  current_value_changed:
    '正式データの値が変更案を作った後に変わっていたため、この変更は反映していません。回答と判断は残っています。該当部門で戦略書を作り直して変更案を作ってから、もう一度確定してください。',
  confirm_failed: '確定できませんでした。正式データも作業内容も変わっていません。',
  insufficient_role: '確定は管理者・管理職のみ行えます。',
  reference_check_failed: '計画からの参照を確認できず、外す処理を止めました。時間をおいて再度お試しください。',
  invalid_request: '送信内容を確認できませんでした。画面を再読み込みしてから、もう一度お試しください。',
  membership_check_unavailable: '権限を確認できませんでした（保存先に接続できません）。時間をおいて再度お試しください。',
  strategy_check_unavailable: '戦略の情報を確認できませんでした（保存先に接続できません）。時間をおいて再度お試しください。',
  stored_state_invalid: '保存済みの作業内容を読み込めませんでした。管理者に確認してください。',
  candidate_missing: '確定の対象の新規プロジェクト案が見つかりません。画面を再読み込みしてください。',
  project_referenced: '計画から外そうとしたプロジェクトが、実行計画などから参照されています。外さずに確定してください。',
  project_missing: '確定の対象のプロジェクトが正式データに見つかりません。画面を再読み込みしてください。',
  project_unknown: '確定の対象のプロジェクトが正式データに見つかりません。画面を再読み込みしてください。',
  project_changed: '対象のプロジェクトが、案を作った後に変わっていました。正式データは変わっていません。画面を再読み込みしてください。',
  project_edit_duplicated: '同じプロジェクトの編集が重複しています。画面を再読み込みしてください。',
  project_removal_duplicated: '同じプロジェクトを外す操作が重複しています。画面を再読み込みしてください。',
  invalid_project: '新規プロジェクトの内容を確認できませんでした。内容を見直してから、もう一度お試しください。',
  invalid_change: '戦略書の変更内容を確認できませんでした。内容を見直してから、もう一度お試しください。',
  duplicate_change: '同じ項目への変更が重複しています。画面を再読み込みしてください。',
  department_missing: '確定の対象の部門が正式データに見つかりません。画面を再読み込みしてください。',
  adoption_department_missing: '採用するプロジェクトの部門が正式データに見つかりません。画面を再読み込みしてください。',
  invalid_departments: '部門の情報を確認できませんでした。画面を再読み込みしてください。',
  draft_id_duplicated: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  draft_department_unknown: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  draft_project_duplicated: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  analysis_draft_unknown: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  analysis_candidates_invalid: '部門間の調整候補が古くなっています。分析し直してから確定してください。',
  selection_department_unknown: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  decision_unknown_candidate: '保存済みの作業内容が正式データと合わなくなりました。画面を再読み込みしてください。',
  dialogue_invalid: '話し合いの結果の内容を確認してください。',
  confirmed_without_record: '確定の記録が不完全です。画面を再読み込みしてください。',
  internal_error: '確定できませんでした（サーバーで処理できませんでした）。正式データも作業内容も変わっていません。',
};

const DEFAULT_ERROR = '処理に失敗しました。時間をおいて再度お試しください。';
const SAVE_INDICATOR_DELAY_MS = 400;
const DECISIONS_UNSAVED_MESSAGE = '採否の保存が終わっていません。保存が終わってから操作してください。';
const SCOPE_SAVING_MESSAGE = '確定対象を保存しています。保存が終わってから操作してください。';
/* 処理中の進行状態。AIの処理は時間がかかるため、何をしているかを利用者に示す */
const BUSY_TEXT: Record<string, string> = {
  initial: '事業・部門戦略を作成しています…',
  regenerated: '回答を反映して戦略書を作り直しています…',
  analyze: '部門間の戦略や役割の整合性を確認しています…',
  proposal: '部門間の調整案を作成しています…',
  regenerate: '採用した調整案を反映した変更案を作成しています…',
  verify: '調整後の計画の整合性を再検証しています…',
  confirm: '戦略書を確定し、正式データへ反映しています…',
};

function linkedProjectOf(departments: readonly unknown[], candidateId: string): AnyRecord | undefined {
  for (const dept of departments) {
    const list = (dept as AnyRecord | null)?.projects;
    const hit = Array.isArray(list) ? list.find((p) => (p as AnyRecord | null)?.sourceCandidateId === candidateId) : undefined;
    if (hit) return hit as AnyRecord;
  }
  return undefined;
}

function errorCode(e: unknown): string | null {
  if (!(e instanceof AuthFetchError)) return null;
  try {
    const code = JSON.parse(e.bodyText ?? '')?.error;
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

function errorBody(e: unknown): FailedStateBody | null {
  if (!(e instanceof AuthFetchError)) return null;
  try {
    return JSON.parse(e.bodyText ?? '') as FailedStateBody;
  } catch {
    return null;
  }
}

/** 通信の失敗（接続できない）と、サーバーが返した理由を区別して表示する。 */
function errorMessage(e: unknown): string {
  if (e instanceof TypeError) return '通信に失敗しました。接続を確認して、もう一度お試しください。';
  const code = errorCode(e);
  return (code && ERROR_MESSAGE[code]) || DEFAULT_ERROR;
}

/** 確定の失敗理由。部門・項目が分かる場合は、どこで止まったかを添える（プロジェクトは項目名を出さない）。 */
function confirmErrorMessage(e: unknown): string {
  const body = errorBody(e);
  const reason = errorMessage(e);
  if (!body?.departmentName) return reason;
  const where = body.item && body.item !== 'project' ? `「${body.departmentName}」の「${body.item}」` : `「${body.departmentName}」`;
  return `${where}で確定を止めました。${reason}`;
}

const dialogueKey = (candidateId: string, topic: string) => `${candidateId} ${topic}`;
type ProposalResponse = {
  ok: true;
  revision: number;
  workspaceVersion: number;
  proposals: AdjustmentProposal[];
  rejectedChanges: number;
};

/* 採否の選択ボタン（部門間の調整・新規プロジェクト候補で共通）。選択中は色と「✓」の両方で示す */
function ChoiceButton({
  selected,
  tone,
  disabled,
  onClick,
  children,
}: {
  selected: boolean;
  tone: 'adopt' | 'reject';
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const selectedClass =
    tone === 'adopt' ? 'border-accent-action bg-accent-action text-white' : 'border-bluegray-deep bg-bluegray-deep text-white';
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-9 min-w-[7.5rem] items-center justify-center gap-1 rounded-full border-2 px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        selected ? selectedClass : 'border-slate-400 bg-white text-slate-900 hover:bg-slate-50'
      }`}
    >
      {selected && <span aria-hidden="true">✓</span>}
      {children}
    </button>
  );
}

/* 判断を保存している間は回転スピナーと「保存中…」、保存できなかったときは理由を、その行に出す */
function SaveStatus({ saving, failed }: { saving: boolean; failed: boolean }) {
  if (saving) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-zinc-600">
        <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-700" />
        保存中…
      </span>
    );
  }
  if (failed) return <span role="alert" className="text-xs text-danger">保存できませんでした。もう一度お試しください。</span>;
  return null;
}

const reopen =(state: WorkspaceState): WorkspaceState => ({ ...state, status: 'draft', confirmed: null });
/* 分析の後に、戦略書・プロジェクトを利用者が変えた。分析結果は旧版になり、確定の前に分析し直す必要がある */
const outdateAnalysis = markAnalysisOutdatedIfPlanChanged;
const nextDraftVersion = (state: WorkspaceState) => Math.max(0, ...state.drafts.map((d) => d.version)) + 1;
const newDraftId = () => `draft-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const CANDIDATE_LABEL = { adopted: '採用', deferred: '保留', rejected: '不採用' } as const;

const PROJECT_PROPOSAL_LABEL = { pending: '未判断', adopted: '採用', rejected: '採用しない' } as const;
const PROJECT_CHANGE_FIELD_LABEL = { title: '計画名', hypothesis: '仮説', reason: '理由', description: '内容' } as const;

/** 変更候補の差分を、表示用の1行ずつの文にする（変わった項目だけ） */
function projectChangeLines(base: ProjectChangeFields, next: ProjectChangeFields): string[] {
  const lines: string[] = [];
  for (const key of ['title', 'hypothesis', 'reason', 'description'] as const) {
    if ((base[key] ?? '') === (next[key] ?? '')) continue;
    lines.push(`${PROJECT_CHANGE_FIELD_LABEL[key]}：${base[key] || '（未設定）'} → ${next[key] || '（未設定）'}`);
  }
  const count = Math.max(base.kpis.length, next.kpis.length);
  for (let i = 0; i < count; i += 1) {
    if (base.kpis[i] === next.kpis[i]) continue;
    lines.push(`KPI${i + 1}：${base.kpis[i] ?? '（なし）'} → ${next.kpis[i] ?? '（なし）'}`);
  }
  return lines;
}
const PROJECT_DECISION_LABEL = { applied: '採用する', deferred: '保留する', discarded: '採用しない', pending: '未判断' } as const;

/* 作業の手順。各STEPは内部の段階（phase）に対応する。STEP2は6問と再生成（phase 2・3）をまとめる */
const STEPS: Array<{ phase: Phase; label: string; title: string }> = [
  { phase: 1, label: 'STEP1', title: '戦略書作成' },
  { phase: 2, label: 'STEP2', title: '6つの問い' },
  { phase: 4, label: 'STEP3', title: '戦略書編集' },
  { phase: 5, label: 'STEP4', title: 'プロジェクト選択' },
];

/* 同じ内容の計画か（空白と大文字小文字を無視して題名で比べる） */
const sameTitle = (a: string, b: string): boolean =>
  a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase();

const linesOf = (v: unknown): string[] =>(Array.isArray(v) ? v.map((x) => String(x)) : typeof v === 'string' && v ? [v] : []);

function projectSummaryOf(state: WorkspaceState, candidateId: string): string {
  for (const draft of state.drafts) {
    const hit = draft.newProjects.find((np) => np.candidateId === candidateId);
    if (!hit) continue;
    const text = ['reason', 'description', 'hypothesis'].map((k) => hit.project[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '');
    return text ?? '';
  }
  return '';
}

function candidateProjectsOf(draft: StrategyDraft | null): Record<string, AnyRecord[]> {
  const out: Record<string, AnyRecord[]> = {};
  for (const np of draft?.newProjects ?? []) (out[np.departmentKey] ??= []).push(np.project);
  return out;
}

const kpisOf = (p: AnyRecord): string[] =>
  [
    ...(((p.okrs as AnyRecord[] | undefined)?.[0]?.keyResults as unknown[] | undefined) ?? []),
    ...((p.kpis as unknown[] | undefined) ?? []),
  ].map(String);

/** 文書の項目（使命・役割・重点課題など）の定義。表示の順序と、対応する提案の項目名。 */
const DOC_FIELDS: Array<{ item: DeptProposalItem; label: string; lines: boolean; hint: string }> = [
  { item: 'mission', label: '事業・部門の使命', lines: false, hint: 'この部門が何のために存在するか' },
  { item: 'strategicRole', label: '全社戦略における役割', lines: false, hint: '全社戦略のどの部分をこの部門が担うか' },
  { item: 'keyIssues', label: '重点課題・勝ち筋', lines: true, hint: '顧客の未解決課題と、自社が選ばれる理由（1行に1項目）' },
];

/** 内部の進行状態。ユーザーには工程の全一覧を常時表示しない。 */
type Phase = 1 | 2 | 3 | 4 | 5 | 6;
type Tab = 'compare' | `dept:${number}`;

function Chip({ tone, children }: { tone: 'ok' | 'warn' | 'neutral'; children: ReactNode }) {
  const cls = {
    ok: 'border-success/30 bg-success-soft text-success',
    warn: 'border-caution/30 bg-caution-soft text-caution',
    neutral: 'border-zinc-200 bg-white text-zinc-700',
  }[tone];
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>;
}

/* ---- CEOチャットの相談文脈（いま見ている画面の内容）。saved は作業版に保存済みかを表す。未保存の編集は saved=false ---- */
type ConsultFocusInput = Omit<ConsultFocus, 'pathname'>;
type ConsultItems = NonNullable<ConsultFocusInput['items']>;

const clipText = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

const CONSULT_DOC_KEYS: TextItemKey[] = ['mission', 'strategicRole', 'keyIssues'];

const DEPT_PHASE_SECTION: Record<Phase, string> = {
  1: 'STEP1 AIによるたたき台',
  2: '6つの問い',
  3: '6つの問い（再生成）',
  4: 'STEP3 戦略書の確認・編集',
  5: 'STEP4 プロジェクト選択',
  6: '確定後の戦略書',
};

/** 画面に出ている文書の項目（採用された変更があればそれ、なければ正式データ）。StrategyBookDesk の docFor と同じ規則 */
function shownTextOf(state: WorkspaceState, dept: Department, k: TextItemKey): string {
  const key = departmentKeyOf(dept as unknown as AnyRecord);
  const applied = (item: DeptProposalItem) =>
    state.selections.find((s) => s.departmentKey === key && s.item === item && s.decision === 'applied');
  if (k === 'intraCollab' || k === 'interCollab') {
    const field = k === 'intraCollab' ? 'intraDeptCollab' : 'interDeptCollab';
    return linesOf(applied('collab')?.proposed[field] ?? currentItemValues(dept as unknown as AnyRecord, 'collab')[field]).join('\n');
  }
  const item = TEXT_SPECS[k].item;
  const key0 = DEPT_PROPOSAL_ITEMS[item].keys[0];
  return linesOf(applied(item)?.proposed[key0] ?? currentItemValues(dept as unknown as AnyRecord, item)[key0]).join('\n');
}

/** 正式データのプロジェクト（確定前の基準）の文章項目。作業版の編集があれば、その内容を優先する */
function savedProjectFieldsOf(state: WorkspaceState, dept: Department, deptKey: string, id: string) {
  const edited = state.projectEdits.find((e) => e.departmentKey === deptKey && e.projectId === id);
  if (edited) return edited.fields;
  const official = dept.projects?.find((p) => stableIdText((p as unknown as AnyRecord).id) === id);
  return official ? projectTextOf(official as unknown as AnyRecord) : undefined;
}

function deptConsultFocus(args: {
  dept: Department;
  deptKey: string;
  phase: Phase;
  state: WorkspaceState;
  docDraft: { deptKey: string; texts: TextDraft; projects: Record<string, ProjectTextDraft> } | null;
  candEdit: { candidateId: string; title: string; reason: string; hypothesis: string; description: string } | null;
}): ConsultFocusInput {
  const { dept, deptKey, phase, state, docDraft, candEdit } = args;
  const items: ConsultItems = [];
  let draft: ConsultFocusInput['draft'];
  if (phase === 5) {
    for (const ps of state.projectSelections.filter((x) => x.departmentKey === deptKey).slice(0, 12)) {
      items.push({ label: clipText(`新規候補：${ps.title}`, 80), value: PROJECT_DECISION_LABEL[ps.decision], saved: true });
    }
    if (candEdit && state.projectSelections.some((x) => x.departmentKey === deptKey && x.candidateId === candEdit.candidateId)) {
      draft = {
        text: clipText(`題名：${candEdit.title}\n目的：${candEdit.reason}\n仮説：${candEdit.hypothesis}\n取り組み内容：${candEdit.description}`, 4000),
        saved: false,
      };
    }
  } else {
    const editing = docDraft !== null && docDraft.deptKey === deptKey ? docDraft : null;
    for (const k of CONSULT_DOC_KEYS) {
      const shown = shownTextOf(state, dept, k);
      const value = editing ? (editing.texts[k] ?? '') : shown;
      items.push({ label: TEXT_LABEL[k], value: clipText(value, 600), saved: value === shown });
    }
    if (editing) {
      const lines: string[] = [];
      for (const k of ALL_TEXT_KEYS) {
        const v = editing.texts[k] ?? '';
        if (v !== shownTextOf(state, dept, k)) lines.push(`${TEXT_LABEL[k]}：${v}`);
      }
      for (const [id, v] of Object.entries(editing.projects)) {
        const base = savedProjectFieldsOf(state, dept, deptKey, id);
        if (!base) continue;
        if (
          v.title !== (base.title ?? '') ||
          v.reason !== (base.reason ?? '') ||
          v.hypothesis !== (base.hypothesis ?? '') ||
          v.description !== (base.description ?? '')
        ) {
          lines.push(`計画「${v.title}」：目的＝${v.reason}／取り組み内容＝${v.description}／仮説＝${v.hypothesis}`);
        }
      }
      if (lines.length > 0) draft = { text: clipText(lines.join('\n'), 4000), saved: false };
    }
  }
  return {
    stage: 3,
    section: clipText(DEPT_PHASE_SECTION[phase], 80),
    departmentName: dept.name,
    items: items.length > 0 ? items : undefined,
    draft,
  };
}

function compareConsultFocus(args: {
  state: WorkspaceState;
  results: Record<string, string>;
  editingProposal: { candidateId: string; text: string } | null;
}): ConsultFocusInput {
  const { state, results, editingProposal } = args;
  const cands = state.analysis?.candidates ?? [];
  const names = internalIdNamesOf([], [], cands.flatMap((c) => c.planRefs));
  const items: ConsultItems = cands.slice(0, 11).map((c, idx) => {
    const decision = state.candidateDecisions[c.id];
    return {
      label: clipText(`調整候補${idx + 1}：${displayTextOf(c.title, names)}`, 80),
      value: decision ? CANDIDATE_LABEL[decision] : '未判断',
      saved: true,
    };
  });
  const v = state.verification;
  if (v) {
    const value =
      v.basisKey !== planBasisKey(state)
        ? '作業内容が変わったため古くなっています（確定前に再検証）'
        : v.changeCount === 0
          ? '変更がないため再検証なし'
          : v.candidates.length === 0
            ? '重複・不整合は見つからなかった'
            : `不整合の候補${v.candidates.length}件`;
    items.push({ label: '再検証の結果', value, saved: true });
  }

  // 話し合いの結果の入力欄のうち、作業版に保存していない内容
  const dialogueLines = cands.flatMap((c) =>
    c.dialogueTopics.flatMap((topic) => {
      const typed = (results[dialogueKey(c.id, topic)] ?? '').trim();
      const savedText = (state.dialogue.find((d) => d.candidateId === c.id && d.topic === topic)?.result ?? '').trim();
      return typed !== savedText ? [`${displayTextOf(c.title, names)}／${displayTextOf(topic, names)}：${typed}`] : [];
    }),
  );
  // 編集中の文章欄は1つだけ渡せる。未保存の調整案 > 未保存の話し合いの結果 > 保存済みの調整案（修正中のみ）の順
  let section = '部門間の調整';
  let draft: ConsultFocusInput['draft'];
  const proposal = editingProposal ? state.adjustmentProposals.find((p) => p.candidateId === editingProposal.candidateId) : undefined;
  const shownProposal = proposal ? (proposal.edited ?? proposal.proposal) : '';
  if (editingProposal) {
    const title = cands.find((c) => c.id === editingProposal.candidateId)?.title ?? '';
    section = clipText(`部門間の調整（調整案を修正中：${title}）`, 80);
  }
  if (editingProposal && editingProposal.text !== shownProposal) {
    draft = { text: clipText(editingProposal.text, 4000), saved: false };
  } else if (dialogueLines.length > 0) {
    draft = { text: clipText(dialogueLines.join('\n'), 4000), saved: false };
  } else if (editingProposal) {
    draft = { text: clipText(editingProposal.text, 4000), saved: true };
  }
  return { stage: 3, section, items: items.length > 0 ? items : undefined, draft };
}

export function StrategyBookDesk({
  departments,
  canEdit,
  canManageDepartments,
  getWriteGate,
  readCompanyId,
  readStrategyId,
  handoffInput,
  handoffDepartment,
  generateDepartment,
  prepareRegeneration,
  renderSixQuestions,
  onConfirmed,
  onExportDepartment,
  onAddDepartment,
  onRenameDepartment,
  onDeleteDepartment,
}: StrategyBookDeskProps) {
  const [loaded, setLoaded] = useState(false);
  const versionRef = useRef<number | null>(null);
  // 複数スコープの読み込みが競合しても、古い会社の応答は反映しない。
  const loadSequenceRef = useRef(0);
  // 今の会社・戦略の組み合わせ。非同期の応答が別の会社・戦略に反映されないよう、送信の前後で比べる
  const scopeKeyRef = useRef('');
  // 6問の未保存の回答を、STEPを移動する前に保存するための関数（部門ごと）
  const sixFlushRef = useRef<Record<string, () => void>>({});
  const [state, setState] = useState<WorkspaceState>(emptyWorkspaceState());
  const latestStateRef = useRef<WorkspaceState>(state);
  const applyState = (next: WorkspaceState) => {
    latestStateRef.current = next;
    setState(next);
  };
  // 作業版への書き込みは1つずつ順に行う（採否・確定対象・検証の保存が、同じ版を取り合って競合しないようにする）
  const writeQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const runWrite = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueueRef.current.then(task, task);
    writeQueueRef.current = run.then(() => undefined, () => undefined);
    return run;
  };
  const lastSaveErrorRef = useRef<string | null>(null);
  // 確定対象の保存中は、押した時点の値を画面に出す（保存が終わるまで、確定対象の判断は保存中として扱う）
  const [scopeDraft, setScopeDraft] = useState<string[] | null>(null);
  const scopeDesiredRef = useRef<string[] | null>(null);
  const scopeRunningRef = useRef(false);
  const [stage2, setStage2] = useState<Stage2View>({ status: 'loading' });
  const [workspaceErrorCode, setWorkspaceErrorCode] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, string>>({});
  const [editingProposal, setEditingProposal] = useState<{ candidateId: string; text: string } | null>(null);
  const [docDraft, setDocDraft] = useState<{ deptKey: string; texts: TextDraft; projects: Record<string, ProjectTextDraft> } | null>(null);
  const [candEdit, setCandEdit] = useState<{ candidateId: string; title: string; reason: string; hypothesis: string; description: string } | null>(null);
  const [manualAdd, setManualAdd] = useState<{ deptKey: string; title: string; purpose: string } | null>(null);
  const [busy, setBusyState] = useState<string | null>(null);
  const busyTaskRef = useRef<string | null>(null);
  // 完了表示は、操作が成功した地点で明示的に記録したものだけを成功とする（失敗・中断・例外は既定で失敗）
  const busySucceededRef = useRef(false);
  // 処理の表示は、画面を離れたときに残さない。終了の処理は各操作の finally で行う
  const setBusy = (kind: string | null) => {
    if (busyTaskRef.current) {
      endAiProcess(busyTaskRef.current, busySucceededRef.current ? 'ok' : 'error');
      busyTaskRef.current = null;
    }
    busySucceededRef.current = false;
    const label = kind ? BUSY_TEXT[kind] : undefined;
    const mode = kind === 'analyze' || kind === 'verify' ? 'analyze' : 'generate';
    if (kind && label) busyTaskRef.current = beginAiProcess(`stage3.${kind}`, label, mode);
    setBusyState(kind);
  };
  const markBusySucceeded = () => {
    busySucceededRef.current = true;
  };
  useEffect(
    () => () => {
      if (busyTaskRef.current) endAiProcess(busyTaskRef.current, 'error');
    },
    [],
  );
  const [notice, setNotice] = useState('');
  const [confirmResult, setConfirmResult] = useState<{ tone: 'ok' | 'error'; message: string } | null>(null);
  const [legacySettled, setLegacySettled] = useState<SettleCounts | null>(null);
  const [tab, setTab] = useState<Tab>('dept:0');
  const [questionsOpen, setQuestionsOpen] = useState(true);
  const [mgmtOpen, setMgmtOpen] = useState(false);
  // 部門ごとの閲覧位置のみを管理。草案・採否・回答は従来どおりサーバーへ保存する。
  const [viewByDept, setViewByDept] = useState<Record<string, Phase>>({});
  // 確定済みの部門で、採否の変更を始めた部門（STEP4の採否画面を開く。変更すると再確定が必要になる）
  const [revisingDept, setRevisingDept] = useState<Record<string, boolean>>({});
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptMission, setNewDeptMission] = useState('');
  const [renaming, setRenaming] = useState<{ index: number; name: string } | null>(null);
  const [pendingTabName, setPendingTabName] = useState<string | null>(null);
  const [pendingChoices, setPendingChoices] = useState<Record<string, string>>({});
  // 確定後の表示。簡潔な完了表示が初期画面で、閲覧・修正の操作を選んだときだけ詳細の画面を開く（保存データは変えない）
  const [confirmedView, setConfirmedView] = useState<'summary' | 'detail'>('summary');
  const handoffOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!handoffDepartment || !readStrategyId) return;
    const key = `${readStrategyId}:${handoffDepartment}`;
    if (handoffOpened.current === key) return;
    const matches = departments.map((dept, index) => dept.name === handoffDepartment ? index : -1).filter((index) => index !== -1);
    if (matches.length !== 1) return;
    handoffOpened.current = key;
    setTab(`dept:${matches[0]}`);
    setConfirmedView('detail');
  }, [departments, handoffDepartment, readStrategyId]);
  useEffect(() => {
    if (handoffInput) setConfirmedView('detail');
  }, [handoffInput]);
  // 調整案の変更（採用による変更案の作成と再検証）を済ませたか。採否を変えると false に戻る（保存はしない）
  const [adjustmentsPrepared, setAdjustmentsPrepared] = useState(false);

  useEffect(() => {
    // 会社・戦略が変わったら、前の会社の未送信の採否と入力中の内容は持ち越さない
    scopeKeyRef.current = `${readCompanyId ?? ''}|${readStrategyId ?? ''}`;
    decisionPatchesRef.current = [];
    decisionDraftRef.current = null;
    setPendingChoices({});
    setFailedDecisionKeys({});
    setManualAdd(null);
    setDocDraft(null);
    setCandEdit(null);
    setEditingProposal(null);
    // 親ページは初回表示後に認証・会社・strategyIdを復元する。
    // 初回マウントだけで読みに行くとスコープ未確定のエラーで永久に止まる。
    if (!readCompanyId || !readStrategyId) {
      loadSequenceRef.current += 1;
      setLoaded(false);
      setStage2({ status: 'loading' });
      return;
    }
    void load();
    // 会社または戦略が切り替わった場合も、そのスコープを読み直す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readCompanyId, readStrategyId]);

  /* 追加した部門は、一覧に現れた時点でそのタブを開く */
  useEffect(() => {
    if (!pendingTabName) return;
    const idx = departments.findIndex((d) => d.name === pendingTabName);
    if (idx >= 0) {
      setTab(`dept:${idx}`);
      setPendingTabName(null);
    }
  }, [departments, pendingTabName]);

  const gate = (): { companyId: string; strategyId: string; revision: number } | null => {
    const g = getWriteGate();
    if (!g.ok) {
      setNotice(g.reason);
      return null;
    }
    return g;
  };

  const applyStage2 = (status: 'confirmed' | 'not_confirmed' | 'story_missing', companyStrategy: string | null) => {
    if (status === 'confirmed') setStage2({ status, companyStrategy: companyStrategy ?? '' });
    else setStage2({ status });
  };

  const load = async () => {
    // STAGE2の閲覧・作業状態のGETに、未保存変更や編集権限を求める書き込みゲートを使わない。
    // 実際の閲覧権限と会社スコープの検証はAPIが実施する。
    if (!readCompanyId || !readStrategyId) return;
    const requestSeq = ++loadSequenceRef.current;
    setLoaded(false);
    setNotice('');
    setWorkspaceErrorCode(null);
    try {
      const res = await authFetchJson<StateResponse>(
        `/api/stage3/strategy-book?companyId=${encodeURIComponent(readCompanyId)}&strategyId=${encodeURIComponent(readStrategyId)}`,
        { method: 'GET' },
      );
      if (requestSeq !== loadSequenceRef.current) return;
      versionRef.current = res.version;
      decisionDraftRef.current = null;
      applyState(decisionPatchesRef.current.length > 0 ? replayDecisions(res.state, decisionPatchesRef.current) : res.state);
      setLegacySettled(res.legacySettled);
      setWorkspaceErrorCode(null);
      applyStage2(res.stage2Status, res.companyStrategy);
      setResults(Object.fromEntries(res.state.dialogue.map((d) => [dialogueKey(d.candidateId, d.topic), d.result])));
    } catch (e) {
      if (requestSeq !== loadSequenceRef.current) return;
      // 作業データの読み込みに失敗しても、STAGE2の判定はサーバーの応答から表示する。
      const body = errorBody(e);
      if (body?.stage2Status) applyStage2(body.stage2Status, body.companyStrategy ?? null);
      else setStage2({ status: 'error', message: errorMessage(e) });
      setWorkspaceErrorCode(body?.error ?? (e instanceof TypeError ? 'network' : 'unknown'));
    } finally {
      if (requestSeq === loadSequenceRef.current) setLoaded(true);
    }
  };

  useEffect(() => {
    const refreshWorkspace = () => { void load(); };
    window.addEventListener('growth:stage3-workspace-updated', refreshWorkspace);
    return () => window.removeEventListener('growth:stage3-workspace-updated', refreshWorkspace);
    // load reads the active company and strategy from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readCompanyId, readStrategyId]);

  const putWorkspace = async (g: { companyId: string; strategyId: string }, state: WorkspaceState, expectedVersion: number) => {
    const saved = await authFetchJson<SaveResponse>('/api/stage3/strategy-book', {
      method: 'PUT',
      json: { companyId: g.companyId, strategyId: g.strategyId, expectedVersion, state },
    });
    notifyCompanionProgressChanged();
    return saved;
  };

  const fetchWorkspace = (g: { companyId: string; strategyId: string }) =>
    authFetchJson<StateResponse>(
      `/api/stage3/strategy-book?companyId=${encodeURIComponent(g.companyId)}&strategyId=${encodeURIComponent(g.strategyId)}`,
      { method: 'GET' },
    ).catch(() => null);

  const saveNow = async (next: WorkspaceState, failureNote = ''): Promise<boolean> => {
    const g = gate();
    const expected = versionRef.current;
    if (!g || expected === null) return false;
    try {
      const res = await putWorkspace(g, next, expected);
      versionRef.current = res.version;
      applyState(next);
      return true;
    } catch (e) {
      // 自動の再検証が版を進めただけなら、最新の版に合わせて保存し直す（利用者の編集は上書きしない）
      if (errorCode(e) === 'version_conflict') {
        const latest = await fetchWorkspace(g);
        if (latest && workspaceSignature(latest.state) === workspaceSignature(latestStateRef.current)) {
          const merged: WorkspaceState = { ...next, verification: verificationFor(next, latest.state.verification) };
          try {
            const res = await putWorkspace(g, merged, latest.version);
            versionRef.current = res.version;
            applyState(merged);
            return true;
          } catch (retryError) {
            failSave(failureNote + errorMessage(retryError));
            return false;
          }
        }
      }
      failSave(failureNote + errorMessage(e));
      return false;
    }
  };

  const failSave = (message: string) => {
    lastSaveErrorRef.current = message;
    setNotice(message);
  };
  // 保存は作業版の書き込みの列に並べる。成功したら、前の保存の失敗の表示を消す（古いエラーを残さない）
  const save = (next: WorkspaceState, failureNote = ''): Promise<boolean> =>
    runWrite(async () => {
      const ok = await saveNow(next, failureNote);
      if (ok && lastSaveErrorRef.current !== null) {
        const previous = lastSaveErrorRef.current;
        lastSaveErrorRef.current = null;
        setNotice((current) => (current === previous ? '' : current));
      }
      return ok;
    });

  const latestForResponse = async (
    g: { companyId: string; strategyId: string },
    requested: { version: number | null; state: WorkspaceState },
  ): Promise<StateResponse | null> => {
    const latest = await fetchWorkspace(g);
    if (!latest) {
      setNotice('作業内容を読み込めませんでした。時間をおいて再度お試しください。');
      return null;
    }
    if (responseStillApplies(requested, latest)) return latest;
    versionRef.current = latest.version;
    applyState(latest.state);
    setNotice('AIの結果を作っている間に作業内容が更新されたため、結果は反映していません。最新の内容を表示しています。もう一度お試しください。');
    return null;
  };

  const stage2Ready = stage2.status === 'confirmed';
  const stage2Message = (): string | undefined => (stage2.status === 'error' ? stage2.message : undefined);
  const decisionsUnsaved = Object.keys(pendingChoices).length > 0;
  const hasUnsavedEdits = decisionsUnsaved || docDraft !== null || candEdit !== null || editingProposal !== null || manualAdd !== null;
  useEffect(() => {
    if (!hasUnsavedEdits) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedEdits]);
  const blockerFor = (busyNow: boolean) =>
    generationBlockerOf({
      loaded,
      canEdit,
      busy: busyNow,
      stage2Status: stage2.status,
      stage2Message: stage2Message(),
      workspaceErrorCode,
    }) ?? (decisionsUnsaved ? DECISIONS_UNSAVED_MESSAGE : scopeDraft !== null ? SCOPE_SAVING_MESSAGE : null);

  /* 生成（初回たたき台・6問反映後の再生成）。対象の部門だけ作り直し、他の部門の草案・候補・判断は残す */
  const generateFor = async (indices: number[], kind: 'initial' | 'regenerated') => {
    const blocker = blockerFor(false);
    if (blocker) {
      setNotice(blocker);
      return;
    }
    setBusy(kind);
    setNotice('');
    try {
      // 未保存の回答は、書き込みゲートの判定より先に保存する（保存後にゲートを確認する）
      if (kind === 'regenerated' && prepareRegeneration) {
        for (const i of indices) {
          const prepared = await prepareRegeneration(i);
          if (!prepared.ok) {
            setNotice(prepared.message);
            return;
          }
        }
      }
      const g = gate();
      if (!g) return;
      const generated: Record<string, StrategyBookGenerateResult> = {};
      const failed: string[] = [];
      for (const i of indices) {
        const dept = departments[i];
        const result = await generateDepartment(i, kind === 'initial' ? 'draft' : 'regen');
        if (result) generated[departmentKeyOf(dept as unknown as AnyRecord)] = result;
        else failed.push(dept.name);
      }
      if (Object.keys(generated).length === 0) {
        setNotice('作れませんでした。時間をおいて再度お試しください。');
        return;
      }
      // 生成には時間がかかるため、結果は開始時の画面の状態ではなく、いま保存されている最新の状態の上に載せる
      const latestWs = await fetchWorkspace(g);
      if (!latestWs) {
        setNotice('作業内容を読み込めませんでした。時間をおいて再度お試しください。');
        return;
      }
      versionRef.current = latestWs.version;
      const base = latestWs.state;
      const official = departments as unknown as AnyRecord[];
      const previous = latestDraft(base);
      const regenKeys = new Set(Object.keys(generated));
      const candidateMap: Record<string, AnyRecord[]> = { ...candidateProjectsOf(previous) };
      for (const [k, r] of Object.entries(generated)) candidateMap[k] = r.projects;
      const draft: StrategyDraft = {
        draftId: newDraftId(),
        kind,
        version: nextDraftVersion(base),
        createdAt: new Date().toISOString(),
        departments: draftDepartmentsFrom(
          official.map((d) => ({ ...d, projects: Array.isArray(d.projects) ? (d.projects as AnyRecord[]).filter((p) => isProjectActive(p)) : d.projects })),
          candidateMap,
        ),
        newProjects: keepRegeneratedCandidates({
          previous: previous?.newProjects ?? [],
          next: newProjectCandidatesFrom(official, candidateMap, previous?.newProjects ?? []),
          regenKeys,
          decidedIds: new Set(base.projectSelections.filter((s) => s.decision !== 'pending').map((s) => s.candidateId)),
        }),
        generatedDepartmentKeys: Object.keys(generated),
      };
      const proposals = Object.fromEntries(Object.entries(generated).map(([k, r]) => [k, r.proposals]));
      const previousSelections = base.selections;
      const next = reopen({
        ...base,
        drafts: [...base.drafts, draft].slice(-MAX_DRAFTS),
        analysis: null,
        verification: null,
        verificationDecisions: {},
        candidateDecisions: {},
        adjustmentProposals: [],
        projectProposals: projectProposalsAfterRegeneration(base.projectProposals, regenKeys, official, candidateMap),
        dialogue: [],
        selections: [
          ...selectionsFrom(official, proposals, previousSelections.filter((s) => regenKeys.has(s.departmentKey))),
          ...previousSelections.filter((s) => !regenKeys.has(s.departmentKey)),
        ],
        projectSelections: projectSelectionsFrom(official, draft.newProjects, base.projectSelections),
      });
      if (!(await save(next))) return;
      markBusySucceeded();
      setViewByDept((prev) => ({
        ...prev,
        ...Object.keys(generated).reduce<Record<string, Phase>>((acc, key) => {
          acc[key] = kind === 'initial' ? 1 : 4;
          return acc;
        }, {}),
      }));
      if (failed.length > 0) setNotice(`作れなかった部門：${failed.join('・')}`);
    } finally {
      setBusy(null);
    }
  };

  const stage3Command = useStage3CommandStore((s) => s.pendingDepartmentName);
  useEffect(() => {
    if (!stage3Command || !loaded) return;
    useStage3CommandStore.getState().clearPending();
    const index = departments.findIndex((d) => d.name === stage3Command);
    if (index < 0) {
      setNotice('指定の部門が見つからないため、戦略書を再生成しませんでした。');
      return;
    }
    if (!canEdit) {
      setNotice('戦略書の再生成は、管理者または管理職のみ実行できます。');
      return;
    }
    void generateFor([index], 'regenerated');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage3Command, loaded]);

  /* 最新の計画案を、部門間で分析する */
  const analyze = async (base: WorkspaceState = state) => {
    const blocker = blockerFor(false);
    if (blocker) {
      setNotice(blocker);
      return;
    }
    const g = gate();
    if (!g) return;
    const existing = state.analysis;
    if (existing && existing.outdated === false) {
      setNotice('部門間の調整は、この計画案で分析済みです。');
      return;
    }
    setBusy('analyze');
    try {
      const requestedVersion = versionRef.current;
      const res = await authFetchJson<AnalyzeResponse>('/api/stage3/adjustment/analyze', {
        method: 'POST',
        json: { companyId: g.companyId, strategyId: g.strategyId },
      });
      const latest = await latestForResponse(g, { version: requestedVersion, state: base });
      if (!latest) return;
      versionRef.current = latest.version;
      const nextState = reopen({
        ...latest.state,
        analysis: {
          draftId: null,
          draftVersion: null,
          createdAt: new Date().toISOString(),
          candidates: res.candidates,
          rejectedCandidates: res.rejectedCandidates,
          rejectedReferences: res.rejectedReferences,
          outdated: false,
        },
        ...carryJudgmentsToCandidates(latest.state, res.candidates),
      });
      const saved = await save(nextState);
      if (saved) {
        markBusySucceeded();
        setResults({});
        const rejected =
          res.rejectedCandidates + res.rejectedReferences > 0
            ? `保存済みにない部門・計画IDを含んだため、${res.rejectedCandidates}件の候補と${res.rejectedReferences}件の参照を採用しませんでした。`
            : '';
        setNotice(
          [
            res.candidates.length === 0
              ? '部門間の調整候補は見つかりませんでした。'
              : `部門間の調整候補を${res.candidates.length}件表示しました。採用・保留・不採用は利用者が選びます。`,
            rejected,
          ]
            .filter(Boolean)
            .join(' '),
        );
        setAdjustmentsPrepared(false);
        if (res.candidates.length > 0) await generateProposalsFor(nextState);
        else await verifyPlan();
        // 部門内の文書確認を中断しない。調整結果は共通タブから確認できる。
      }
    } catch (e) {
      if (errorCode(e) === 'insufficient_departments') {
        await save(reopen({ ...base, analysis: null, candidateDecisions: {}, adjustmentProposals: [], projectProposals: [], dialogue: [] }));
        setNotice(ERROR_MESSAGE.insufficient_departments + ' 戦略書の作成は続けられます。');
      } else {
        setNotice(errorMessage(e));
      }
    } finally {
      setBusy(null);
    }
  };

  const filledDialogue = (): DialogueResult[] => {
    const candidates = state.analysis?.candidates ?? [];
    return candidates.flatMap((c) =>
      c.dialogueTopics.flatMap((topic) => {
        const result = (results[dialogueKey(c.id, topic)] ?? '').trim();
        return result ? [{ candidateId: c.id, topic, result }] : [];
      }),
    );
  };

  /* 利用者が採用した調整案を、変更案作成の入力として加える（話し合いの記録にはしない） */
  const approvedAdjustmentDialogue = (s: WorkspaceState): DialogueResult[] =>
    (s.analysis?.candidates ?? []).flatMap((c) => {
      if (s.candidateDecisions[c.id] !== 'adopted') return [];
      const p = s.adjustmentProposals.find((x) => x.candidateId === c.id);
      const topic = c.dialogueTopics[0];
      if (!p || !topic) return [];
      const lines = [p.edited ?? p.proposal];
      for (const ch of p.changes) {
        const dept = c.departments.find((d) => d.departmentKey === ch.departmentKey)?.name ?? '';
        const plan = ch.projectId
          ? c.planRefs.find((r) => r.departmentKey === ch.departmentKey && r.projectId === ch.projectId)?.projectTitle
          : undefined;
        lines.push(`・${dept}${plan ? `「${plan}」` : ''}（${PROPOSAL_ITEM_LABEL[ch.item]}）：${ch.change}`);
      }
      return [{ candidateId: c.id, topic, result: lines.join('\n').slice(0, 1000) }];
    });

  const scrollToVerificationResults = () =>
    window.setTimeout(() => document.getElementById('stage3-verification-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200);

  /* 最終確認へ進む。判断と修正を保存し、採用があれば採用した調整案で変更案を作って計画を再検証する。全件不採用なら変更案は作らず、計画の再検証だけを行う。保存や作成が失敗したら成功扱いにしない */
  const applyAdjustments = async () => {
    const g = gate();
    const current = state.analysis;
    if (!g || !current) return;
    const pending = editingProposal;
    const base = reopen({
      ...state,
      dialogue: filledDialogue(),
      adjustmentProposals: pending
        ? withAdjustmentEdit(state.adjustmentProposals, pending.candidateId, pending.text)
        : state.adjustmentProposals,
    });
    const adoptedCount = (state.analysis?.candidates ?? []).filter((c) => base.candidateDecisions[c.id] === 'adopted').length;
    setBusy(adoptedCount === 0 ? 'verify' : 'regenerate');
    setNotice('');
    try {
      if (!(await save(base))) return;
      if (pending) setEditingProposal(null);
      const requestedVersion = versionRef.current;
      const approved = approvedAdjustmentDialogue(base);
      if (adoptedCount === 0) {
        const verifiedAlready = state.verification?.basisKey === planBasisKey(base);
        if (!verifiedAlready && (await verifyPlan()) !== 'saved') return;
        markBusySucceeded();
        setAdjustmentsPrepared(true);
        scrollToVerificationResults();
        return;
      }
      if (approved.length === 0) {
        markBusySucceeded();
        setNotice('採用した調整案がないため、変更案は作りませんでした。判断は保存しました。');
        return;
      }
      const res = await authFetchJson<RegenerateResponse>('/api/stage3/adjustment/regenerate', {
        method: 'POST',
        json: {
          companyId: g.companyId,
          strategyId: g.strategyId,
          candidates: current.candidates.filter((c) => base.candidateDecisions[c.id] === 'adopted'),
          dialogue: [...base.dialogue, ...approved],
        },
      });
      const latest = await latestForResponse(g, { version: requestedVersion, state: base });
      if (!latest) return;
      versionRef.current = latest.version;
      // 今回の確定対象の部門だけを反映する。対象外の部門の作業（草案・判断・未反映の変更）は、再生成の結果で上書きしない
      const inScope = res.departments.filter((d) => scopeKeys.has(d.departmentKey));
      const proposals = Object.fromEntries(inScope.map((d) => [d.departmentKey, d.proposals]));
      const responded = new Set(inScope.map((d) => d.departmentKey));
      const official = departments as unknown as AnyRecord[];
      const involvedKeys = new Set(
        current.candidates
          .filter((c) => base.candidateDecisions[c.id] === 'adopted')
          .flatMap((c) => c.departments.map((d) => d.departmentKey))
          .filter((key) => scopeKeys.has(key)),
      );
      const saved = await save({
        ...latest.state,
        selections: [
          ...selectionsFrom(official, proposals, latest.state.selections.filter((s) => responded.has(s.departmentKey))),
          ...latest.state.selections.filter((s) => !responded.has(s.departmentKey)),
        ],
        projectProposals: [
          ...latest.state.projectProposals.filter((p) => !involvedKeys.has(p.departmentKey)),
          ...res.projects.filter((p) => scopeKeys.has(p.departmentKey)).map((p) => ({ ...p, decision: 'pending' as const })),
        ],
      });
      if (!saved) return;
      // 検証が保存されなかった・失敗した場合は、成功として通知しない（理由は verifyPlan が表示済み）
      if ((await verifyPlan()) !== 'saved') return;
      markBusySucceeded();
      setAdjustmentsPrepared(true);
      setTab('compare');
      scrollToVerificationResults();
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const decisionPatchesRef = useRef<DecisionEntry<WorkspaceState>[]>([]);
  const decisionDraftRef = useRef<WorkspaceState | null>(null);
  const decisionRunRef = useRef<Promise<void>>(Promise.resolve());
  const [failedDecisionKeys, setFailedDecisionKeys] = useState<Record<string, true>>({});
  const saveIndicatorRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; task: string | null }>({ timer: null, task: null });

  useEffect(
    () => () => stopSaveIndicator('error'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /* 短い保存では上部の表示を出さない（ちらつき防止）。保存が続くときだけ、共通の処理中表示に載せる */
  const startSaveIndicator = () => {
    const ref = saveIndicatorRef.current;
    if (ref.timer || ref.task) return;
    ref.timer = setTimeout(() => {
      ref.timer = null;
      ref.task = beginAiProcess('stage3.save', '判断内容を保存しています…', 'generate');
    }, SAVE_INDICATOR_DELAY_MS);
  };

  const stopSaveIndicator = (outcome: 'ok' | 'error') => {
    const ref = saveIndicatorRef.current;
    if (ref.timer) {
      clearTimeout(ref.timer);
      ref.timer = null;
    }
    if (ref.task) {
      endAiProcess(ref.task, outcome);
      ref.task = null;
    }
  };

  const releaseDecisionKeys = (keys: string[]) => {
    const still = new Set(decisionPatchesRef.current.map((p) => p.key));
    const done = keys.filter((k) => !still.has(k));
    if (done.length > 0) setPendingChoices((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !done.includes(k))));
  };

  /* 保存できなかった判断を取り除く。画面は保存済みの状態のまま戻り、その行に理由を出す */
  const dropFailedDecisions = (entries: DecisionEntry<WorkspaceState>[]) => {
    const dropped = new Set(entries);
    decisionPatchesRef.current = decisionPatchesRef.current.filter((p) => !dropped.has(p));
    decisionDraftRef.current = null;
    const keys = [...new Set(entries.map((p) => p.key))];
    setFailedDecisionKeys((prev) => ({ ...prev, ...Object.fromEntries(keys.map((k) => [k, true as const])) }));
    releaseDecisionKeys(keys);
    if (decisionPatchesRef.current.length === 0) stopSaveIndicator('error');
  };

  /* 採否の保存は1つずつ順に行う。送信した判断だけを保存済みにし、送信中に追加された判断は次の保存に残す。
     競合したら最新の状態に判断を積み直して書き直す。失敗した判断は画面に残し、再試行できるようにする */
  const flushDecisions = async () => {
    if (decisionPatchesRef.current.length === 0) return;
    const scope = scopeKeyRef.current;
    const g = gate();
    if (!g || versionRef.current === null) {
      dropFailedDecisions(decisionPatchesRef.current);
      return;
    }
    let sent: DecisionEntry<WorkspaceState>[] = [];
    try {
      let draft = decisionDraftRef.current ?? replayDecisions(latestStateRef.current, decisionPatchesRef.current);
      for (let attempt = 0; ; attempt += 1) {
        sent = [...decisionPatchesRef.current];
        try {
          const res = await putWorkspace(g, draft, versionRef.current);
          versionRef.current = res.version;
          break;
        } catch (e) {
          if (errorCode(e) !== 'version_conflict' || attempt >= 2) throw e;
          const latest = await fetchWorkspace(g);
          if (!latest) throw e;
          versionRef.current = latest.version;
          draft = replayDecisions(latest.state, decisionPatchesRef.current);
        }
      }
      if (scopeKeyRef.current !== scope) return;
      const settled = settleSentDecisions(decisionPatchesRef.current, sent, draft);
      decisionPatchesRef.current = settled.rest;
      decisionDraftRef.current = settled.draft;
      applyState(draft);
      releaseDecisionKeys(settled.done.map((p) => p.key));
      settled.done.forEach((p) => p.after?.());
      if (decisionPatchesRef.current.length === 0) stopSaveIndicator('ok');
    } catch {
      if (scopeKeyRef.current === scope) dropFailedDecisions(sent.length > 0 ? sent : decisionPatchesRef.current);
    }
  };

  /* 採否の判断を保存キューへ入れる。同じ判断が保存中なら二重に送らない。失敗時は保存済みの状態へ戻す（flushDecisions） */
  const decide = (key: string, value: string, patch: (s: WorkspaceState) => WorkspaceState, afterSaved?: () => void) => {
    if (!gate() || versionRef.current === null) {
      setNotice('作業内容を読み込めませんでした。時間をおいて再度お試しください。');
      return;
    }
    if (decisionPatchesRef.current.some((p) => p.key === key)) return;
    setAdjustmentsPrepared(false);
    decisionPatchesRef.current = [...decisionPatchesRef.current, { key, apply: patch, after: afterSaved }];
    decisionDraftRef.current = patch(decisionDraftRef.current ?? replayDecisions(latestStateRef.current, decisionPatchesRef.current.slice(0, -1)));
    setFailedDecisionKeys((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setPendingChoices((prev) => ({ ...prev, [key]: value }));
    startSaveIndicator();
    decisionRunRef.current = decisionRunRef.current.then(() => runWrite(() => flushDecisions()));
  };

  const choiceOf = <T extends string>(key: string, saved: T | undefined): T | undefined => (pendingChoices[key] as T | undefined) ?? saved;
  const candidateChoice = (id: string) => choiceOf(`cand:${id}`, state.candidateDecisions[id]);
  /* 行の表示には保存済みの値だけを使う（保存中・保存失敗の行は、確定した採否として見せない） */
  const rowSave = (key: string) => ({ saving: key in pendingChoices, failed: failedDecisionKeys[key] === true });

  /* 採否の判断。調整案の編集中の文があれば、同じ保存で残す。保留・未判断へ戻す操作は通常画面に置かない（既存の判断は上書きできる） */
  /* 対象外の事業・部門にも変更が及ぶ調整案は、採用できない（一部だけ反映して完了にしない）。対象に含めてから採用してもらう */
  const refuseOutsideScope = (c: AdjustmentCandidate): boolean => {
    const outside = outsideScopeNamesOf(c.departments, scopeKeys);
    if (outside.length === 0) return false;
    setNotice(`「${showText(c.title)}」は、今回の確定対象の外の事業・部門（${outside.join('・')}）にも変更を求めるため採用できません。対象に含めてから採用してください。`);
    return true;
  };

  const decideCandidate = (id: string, decision: 'adopted' | 'rejected') => {
    const target = (state.analysis?.candidates ?? []).find((c) => c.id === id);
    if (decision === 'adopted' && target && refuseOutsideScope(target)) return;
    const pending = editingProposal?.candidateId === id ? editingProposal.text : null;
    decide(
      `cand:${id}`,
      decision,
      (s) =>
        reopen({
          ...s,
          candidateDecisions: { ...s.candidateDecisions, [id]: decision },
          adjustmentProposals: pending === null ? s.adjustmentProposals : withAdjustmentEdit(s.adjustmentProposals, id, pending),
        }),
      () => setEditingProposal(null),
    );
  };

  /* 調整案の修正を保存する（判断は変えない）。null なら AI の原文に戻す */
  const saveProposalEdit = async (id: string, text: string | null) => {
    const saved = await save(reopen({ ...state, adjustmentProposals: withAdjustmentEdit(state.adjustmentProposals, id, text) }));
    if (saved) setEditingProposal(null);
  };

  const projectProposalKey = (p: { departmentKey: string; projectId: string }) => `pp:${p.departmentKey}|${p.projectId}`;

  /* 計画・KPIの変更候補の採否。採用した変更は、確定したときだけ正式データに反映される */
  const decideProjectProposal = (target: ProjectProposal, decision: 'adopted' | 'rejected') =>
    decide(
      projectProposalKey(target),
      decision,
      (s) =>
        reopen({
          ...s,
          projectProposals: s.projectProposals.map((p) =>
            p.departmentKey === target.departmentKey && p.projectId === target.projectId ? { ...p, decision } : p,
          ),
        }),
    );

  const proposalOf = (candidateId: string) => state.adjustmentProposals.find((p) => p.candidateId === candidateId);

  /* 再検証で見つかった候補の採否。採用すると部門間調整の候補に加わり、調整案・変更案の作成に乗る（正式データは確定まで変えない） */
  /* 未判断の調整候補だけを、まとめて不採用にする（判断済みの候補は変えない） */
  const rejectUndecidedAdjustments = () => {
    const picks = rejectUndecidedCandidates(state.analysis?.candidates ?? [], state.candidateDecisions);
    if (Object.keys(picks).length === 0) return;
    void save(reopen({ ...state, candidateDecisions: { ...state.candidateDecisions, ...picks } }), '採否を保存できませんでした。');
  };

  /* 未判断の再検証の結果だけを、まとめて不採用にする（判断済みは変えない。正式データは変わらない） */
  const rejectUndecidedVerificationResults = () => {
    if (!state.verification) return;
    const picks = rejectUndecidedVerifications(state.verification.candidates, state.verificationDecisions);
    if (Object.keys(picks).length === 0) return;
    void save({ ...state, verificationDecisions: { ...(state.verificationDecisions ?? {}), ...picks } }, '採否を保存できませんでした。');
  };

  const decideVerification = (candidate: AdjustmentCandidate, decision: 'adopted' | 'rejected') => {
    if (decision === 'adopted' && refuseOutsideScope(candidate)) return;
    if (decision === 'adopted' && (state.analysis?.candidates.length ?? 0) >= MAX_CANDIDATES) {
      setNotice('部門間の調整の候補が上限に達しているため、この候補は採用できません。');
      return;
    }
    const adoptedState = decision === 'adopted' ? decideVerificationCandidate(state, candidate, 'adopted') : null;
    decide(
      `vr:${verificationIssueKey(candidate)}`,
      decision,
      (s) => decideVerificationCandidate(s, candidate, decision) ?? s,
      () => {
        if (adoptedState) {
          pendingAutoFinalRef.current = true;
          void generateProposalsFor(adoptedState);
        }
      },
    );
  };

  /* AIの調整案を、分析済みの候補ごとに作る。分析の直後は自動で作る。内容は保存して、利用者が確認する（採用はしない） */
  const generateProposalsFor = async (base: WorkspaceState) => {
    const g = gate();
    const current = base.analysis;
    if (!g || !current) return;
    const missing = current.candidates.filter((c) => !base.adjustmentProposals.some((p) => p.candidateId === c.id));
    if (missing.length === 0) return;
    setBusy('proposal');
    setNotice('');
    setEditingProposal(null);
    try {
      const requestedVersion = versionRef.current;
      const res = await authFetchJson<ProposalResponse>('/api/stage3/adjustment/propose', {
        method: 'POST',
        json: {
          companyId: g.companyId,
          strategyId: g.strategyId,
          candidates: missing,
        },
      });
      if (res.proposals.length === 0) {
        setNotice('AI調整案を作れませんでした。時間をおいて、もう一度お試しください。');
        return;
      }
      const latest = await latestForResponse(g, { version: requestedVersion, state: base });
      if (!latest) return;
      versionRef.current = latest.version;
      const replaced = new Set(res.proposals.map((p) => p.candidateId));
      const saved = await save(
        reopen({
          ...latest.state,
          adjustmentProposals: [...latest.state.adjustmentProposals.filter((p) => !replaced.has(p.candidateId)), ...res.proposals],
        }),
      );
      if (saved) {
        markBusySucceeded();
        setNotice(`AI調整案を${res.proposals.length}件作りました。内容を確認して、採用する・採用しないを選んでください。`);
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  /* 作業版の計画を、保存済みの正式データに当てて部門間で再検証する。結果は作業版に保存する（正式データは変えない） */
  const verifyPlan = async (): Promise<'saved' | 'skipped' | 'failed'> => {
    const g = gate();
    if (!g) return 'failed';
    try {
      const res = await runWrite(() =>
        authFetchJson<VerifyResponse>('/api/stage3/adjustment/verify', {
          method: 'POST',
          json: { companyId: g.companyId, strategyId: g.strategyId },
        }),
      );
      if (res.persisted && res.state) {
        versionRef.current = res.workspaceVersion;
        applyState(res.state);
        return 'saved';
      }
      applyState({ ...latestStateRef.current, verification: res.verification });
      setNotice('検証結果を保存できませんでした。画面を再読み込みしてから、もう一度お試しください。');
      return 'failed';
    } catch (e) {
      setNotice(errorMessage(e));
      return errorCode(e) === 'insufficient_departments' ? 'skipped' : 'failed';
    }
  };

  /* 重点プロジェクトを手で追加する。作業版の候補と採否（未判断）に入れる。正式データは確定時にだけ変わる */
  const addManual = async (dept: Department) => {
    if (!manualAdd) return;
    const blocker = blockerFor(false);
    if (blocker) {
      setNotice(blocker);
      return;
    }
    const result = addManualProject(state, {
      departmentKey: departmentKeyOf(dept as unknown as AnyRecord),
      departmentName: dept.name,
      officialTitles: ((dept.projects ?? []) as unknown as AnyRecord[]).map((p) => String(p.title ?? '')),
      title: manualAdd.title,
      purpose: manualAdd.purpose,
    });
    if (!result.ok) {
      setNotice(
        result.error === 'duplicate_title'
          ? 'この部門に、同じ名前の計画・候補がすでにあります。'
          : result.error === 'invalid_title'
            ? 'プロジェクト名を入力してください。'
            : '戦略書のたたき台を作ってから、プロジェクトを追加してください。',
      );
      return;
    }
    if (await save(reopen(outdateAnalysis(state, result.state)), '重点プロジェクトを追加できませんでした。')) setManualAdd(null);
  };

  const decideProject = (target: ProjectSelection, decision: ProjectSelection['decision']) =>
    decide(
      `proj:${target.candidateId}`,
      decision,
      (s) =>
        reopen(outdateAnalysis(s, {
          ...s,
          projectSelections: s.projectSelections.map((p) => (p.candidateId === target.candidateId ? { ...p, decision } : p)),
        })),
    );

  /* 戦略書の編集を、作業版として一度に保存する。正式データ（部門の現在の値）は変えない。確定時に照合される。 */
  const saveDocEdits = async (
    dept: Department,
    original: TextDraft,
    draft: TextDraft,
    shownProjects: Record<string, ProjectTextDraft>,
    draftProjects: Record<string, ProjectTextDraft>,
  ) => {
    const key = departmentKeyOf(dept as unknown as AnyRecord);
    const changed = ALL_TEXT_KEYS.filter((k) => (draft[k] ?? '') !== (original[k] ?? ''));
    const changedProjects = Object.keys(draftProjects).filter((id) => shownProjects[id] && !sameFields(draftProjects[id], shownProjects[id]));
    if (changed.length === 0 && changedProjects.length === 0) {
      setDocDraft(null);
      setNotice('変更はありません。');
      return;
    }
    const linesOfDraft = (k: TextItemKey): string[] => (draft[k] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const valueOf = (k: TextItemKey): string | string[] => (TEXT_SPECS[k].lines ? linesOfDraft(k) : (draft[k] ?? '').trim());
    for (const k of changed) {
      if (valueOf(k).length === 0) {
        setNotice(`「${TEXT_LABEL[k]}」が空です。内容を入力するか、「編集をやめる」を押してください。`);
        return;
      }
    }
    for (const id of changedProjects) {
      if (draftProjects[id].title.trim() === '') {
        setNotice('プロジェクト名が空です。名前を入力するか、「編集をやめる」を押してください。');
        return;
      }
    }
    let projectEdits: ProjectEdit[] = [...state.projectEdits];
    for (const id of changedProjects) {
      const official = dept.projects?.find((p) => stableIdText((p as unknown as AnyRecord).id) === id);
      if (!official) continue;
      const base = projectTextOf(official as unknown as AnyRecord);
      const value = draftProjects[id];
      const shown = shownProjects[id];
      const pick = (field: keyof ProjectTextDraft, officialValue: string | null): string | null =>
        value[field].trim() === shown[field].trim() ? officialValue : value[field].trim() || null;
      const fields: ProjectTextFields = {
        title: value.title.trim() === shown.title.trim() ? base.title : value.title.trim(),
        reason: pick('reason', base.reason),
        hypothesis: pick('hypothesis', base.hypothesis),
        description: pick('description', base.description),
      };
      projectEdits = projectEdits.filter((e) => !(e.departmentKey === key && e.projectId === id));
      if (!sameFields(fields, base)) projectEdits.push({ departmentKey: key, projectId: id, fields, base });
    }
    let selections = state.selections;
    for (const item of [...new Set(changed.map((k) => TEXT_SPECS[k].item))]) {
      const proposed: AnyRecord =
        item === 'collab'
          ? {
              intraDeptCollab: linesOfDraft('intraCollab'),
              interDeptCollab: linesOfDraft('interCollab'),
              needsCollab: [...new Set([...linesOfDraft('intraCollab'), ...linesOfDraft('interCollab')])],
            }
          : { [DEPT_PROPOSAL_ITEMS[item].keys[0]]: valueOf(changed.find((k) => TEXT_SPECS[k].item === item)!) };
      const selection: Selection = {
        departmentKey: key,
        departmentName: dept.name,
        item,
        proposed,
        base: currentItemValues(dept as unknown as AnyRecord, item),
        decision: 'applied',
      };
      const existing = selections.find((s) => s.departmentKey === key && s.item === item);
      selections = existing ? selections.map((s) => (s === existing ? selection : s)) : [...selections, selection];
    }
    const ok = await save(reopen(outdateAnalysis(state, { ...state, selections, projectEdits })));
    if (ok) {
      setDocDraft(null);
      setNotice('戦略書の編集を保存しました（作業版・未確定）。確定すると、戦略書に反映されます。');
    }
  };

  /* 既存プロジェクトを「計画から外す」。物理削除はせず、確定時に無効化する。実行中・採用済みの計画は、確定時に止めて中止にしてもらう。 */
  const removeProject = async (key: string, projectId: string, title: string) => {
    const g = gate();
    if (!g) return;
    const dept = departments.find((d) => departmentKeyOf(d as unknown as AnyRecord) === key);
    const official = dept?.projects?.find((p) => stableIdText((p as unknown as AnyRecord).id) === projectId);
    if (!official) {
      setNotice('この計画は正式データに見つからないため、計画から外せません。');
      return;
    }
    const ok = await save(
      reopen(outdateAnalysis(state, {
        ...state,
        projectRemovals: [
          ...state.projectRemovals.filter((r) => !(r.departmentKey === key && r.projectId === projectId)),
          { departmentKey: key, projectId, base: { title: projectTextOf(official as unknown as AnyRecord).title } },
        ],
      })),
    );
    if (ok) {
      setDocDraft((prev) => (prev ? { ...prev, projects: Object.fromEntries(Object.entries(prev.projects).filter(([id]) => id !== projectId)) } : prev));
      setNotice(`「${title}」を計画から外す予定にしました（作業版・未確定）。確定すると、正式データから外れます（削除はせず、無効化します）。採用済みや実行中の計画は確定時に外せないため、STAGE4で中止してください。`);
    }
  };

  const restoreProject = async (key: string, projectId: string, title: string) => {
    const ok = await save(
      reopen(outdateAnalysis(state, {
        ...state,
        projectRemovals: state.projectRemovals.filter((r) => !(r.departmentKey === key && r.projectId === projectId)),
      })),
    );
    if (ok) setNotice(`「${title}」を元に戻しました。`);
  };

  const saveCandidateEdit = async () => {
    if (!candEdit) return;
    if (!candEdit.title.trim()) {
      setNotice('題名は空にできません。');
      return;
    }
    const next = editCandidateProject(state, candEdit.candidateId, {
      title: candEdit.title,
      reason: candEdit.reason,
      hypothesis: candEdit.hypothesis,
      description: candEdit.description,
    });
    setCandEdit(null);
    const ok = await save(reopen(outdateAnalysis(state, next)));
    if (ok) setNotice('新規プロジェクトの内容を保存しました（未確定）。');
  };

  /* 部門の追加・名称変更・削除（既存の部門の処理を使い、削除は関連データがあれば拒否する） */
  const addDept = async () => {
    const error = validateDepartmentName(newDeptName, departments.map((d) => d.name));
    if (error) {
      setNotice(error);
      return;
    }
    const name = newDeptName.trim();
    const ok = await onAddDepartment(name, newDeptMission.trim());
    if (ok) {
      setNewDeptName('');
      setNewDeptMission('');
      setPendingTabName(name);
      setNotice(`「${name}」を追加しました。タブから、その部門のたたき台を作れます。`);
    }
  };

  const renameDept = async () => {
    if (!renaming) return;
    const others = departments.filter((_, i) => i !== renaming.index).map((d) => d.name);
    const error = validateDepartmentName(renaming.name, others);
    if (error) {
      setNotice(error);
      return;
    }
    const ok = await onRenameDepartment(renaming.index, renaming.name.trim());
    if (ok) {
      setNotice(`部門名を「${renaming.name.trim()}」に変えました。`);
      setRenaming(null);
    }
  };

  const deleteDept = async (index: number) => {
    const dept = departments[index];
    if (!dept) return;
    const key = departmentKeyOf(dept as unknown as AnyRecord);
    const blockers = departmentDeleteBlockers(dept as unknown as AnyRecord);
    if (blockers.length > 0) {
      setNotice(`「${dept.name}」は削除できません。関連データを守るため、削除を拒否しています。`);
      return;
    }
    const ok = await onDeleteDepartment(index);
    if (!ok) return;
    if (versionRef.current !== null) await save(pruneWorkspaceForDepartment(state, key));
    setNotice(`「${dept.name}」を削除しました。`);
    setTab('dept:0');
  };

  /* 確定：未判断が残っていれば確定しない。確定は全件をサーバーで検証してから、1回の処理で書く */
  const confirm = async () => {
    setConfirmResult(null);
    if (scopeDraft !== null) {
      setConfirmResult({ tone: 'error', message: SCOPE_SAVING_MESSAGE });
      return;
    }
    const blocker = blockerFor(false);
    if (blocker) {
      setConfirmResult({ tone: 'error', message: blocker });
      return;
    }
    const outsideAdopted = adoptedOutsideScopeBlockerOf(state, scopeKeys);
    if (scopeBlocker ?? outsideAdopted) {
      setConfirmResult({ tone: 'error', message: (scopeBlocker ?? outsideAdopted) as string });
      return;
    }
    const workBlock = scopeCount < 2 ? departmentWorkBlockerOf(workGaps) : null;
    if (workBlock) {
      setConfirmResult({ tone: 'error', message: workBlock });
      return;
    }
    const analysisBlock = analysisBlockerOf(scopeCount, state.analysis);
    if (analysisBlock) {
      setConfirmResult({ tone: 'error', message: analysisBlock });
      return;
    }
    const undecided = (state.analysis?.candidates ?? []).filter((c) => touchesScope(c.departments, scopeKeys) && !state.candidateDecisions[c.id]).length;
    const pending = state.selections.filter((s) => s.decision === 'pending' && scopeKeys.has(s.departmentKey)).length;
    if (pending > 0) {
      setConfirmResult({ tone: 'error', message: `旧形式の未判断の変更案が${pending}件残っています。画面を再読み込みしてから、もう一度確定してください。` });
      return;
    }
    if (undecided > 0) {
      setConfirmResult({ tone: 'error', message: `部門間調整の判断が${undecided}件残っています。採用する・採用しないのいずれかを選んでください。` });
      return;
    }
    const g = getWriteGate();
    if (!g.ok) {
      setConfirmResult({ tone: 'error', message: g.reason });
      return;
    }
    if (versionRef.current === null) {
      setConfirmResult({ tone: 'error', message: '作業内容を読み込めていません。画面を再読み込みしてください。' });
      return;
    }
    setBusy('confirm');
    setNotice('');
    try {
      if (state.status === 'draft' && state.verification?.basisKey !== planBasisKey(state)) {
        setBusy('verify');
        const verified = await verifyPlan();
        if (verified === 'failed') {
          setConfirmResult({ tone: 'error', message: '調整後の計画を再検証できなかったため、確定しませんでした。時間をおいて、もう一度お試しください。' });
          return;
        }
        markBusySucceeded();
        setBusy('confirm');
      }
      await authFetchJson<ConfirmResponse>('/api/stage3/strategy-book/confirm', {
        method: 'POST',
        json: { companyId: g.companyId, strategyId: g.strategyId, expectedRevision: g.revision, expectedVersion: versionRef.current },
      });
      markBusySucceeded();
      notifyCompanionProgressChanged();
      await load();
      setViewByDept({});
      setConfirmedView('summary');
      setRevisingDept({});
      await onConfirmed();
    } catch (e) {
      const code = errorCode(e);
      setConfirmResult({ tone: 'error', message: confirmErrorMessage(e) });
      if (code === 'revision_changed' || code === 'version_conflict' || code === 'current_value_changed') await load();
    } finally {
      setBusy(null);
    }
  };

  /* ---- 表示 ---- */
  const latest = latestDraft(state);
  const confirmed = state.status === 'confirmed';
  const isBusy = busy !== null;
  const writeGate = getWriteGate();
  const writeBlocker = writeGate.ok ? null : writeGate.reason;
  const canOperate = canEdit && loaded && !isBusy && writeBlocker === null;
  const operateBlocker = !canEdit
    ? '編集は管理者・管理職のみ行えます。'
    : !loaded
      ? '作業内容を読み込んでいます。'
      : isBusy
        ? '処理が終わるまでお待ちください。'
        : writeBlocker;
  const analysis = state.analysis;
  const staleAnalysis = !!analysis && analysis.outdated !== false;
  const undecidedCandidateCount = (analysis?.candidates ?? []).filter((c) => !state.candidateDecisions[c.id]).length;
  const genBlocker = blockerFor(isBusy);
  const idNames = internalIdNamesOf(departments, state.drafts.flatMap((d) => d.newProjects), [
    ...(state.analysis?.candidates ?? []),
    ...(state.verification?.candidates ?? []),
  ].flatMap((c) => c.planRefs));
  const showText = (text: string) => displayTextOf(text, idNames);

  /* 画面の上部に1か所だけ出す、操作を止める重大な問題（STAGE2の状態・作業データの保存先） */
  const blockingError: string | null = !loaded
    ? null
    : stage2.status === 'not_confirmed' && latest?.source !== 'autopilot'
      ? ERROR_MESSAGE.stage2_not_confirmed
      : stage2.status === 'story_missing'
        ? ERROR_MESSAGE.stage2_story_missing
        : stage2.status === 'error'
          ? stage2.message
          : workspaceErrorCode === 'workspace_table_missing'
            ? ERROR_MESSAGE.workspace_table_missing
            : workspaceErrorCode
              ? ERROR_MESSAGE.workspace_unavailable
              : null;

  const reasonLine = (reason: string | null) =>
    reason && !blockingError && !isBusy ?<p className="text-xs text-caution">※ {reason}</p> : null;

  const tabs: Array<{ id: Tab; label: string }> = [
    ...departments.map((d, i) => ({ id: `dept:${i}` as Tab, label: d.name })),
    { id: 'compare', label: '部門間調整' },
  ];

  // 確定済みでも、今回の確定対象に入っていない部門は確定していない（部門の確定と全社の確定を混同しない）
  // 確定済みの事業・部門は累積で読む（修正のための編集や、後から別の事業を確定しても外れない）
  const confirmedKeys = confirmedDepartmentKeysOf(state, departments);
  const confirmedInScope = (key: string) => confirmedKeys.has(key);
  const latestGeneratedVersion = (key: string, kind: StrategyDraft['kind']) =>
    Math.max(0, ...state.drafts
      .filter((d) => d.kind === kind && (d.generatedDepartmentKeys ?? []).includes(key))
      .map((d) => d.version));
  /* 初回たたき台を作り直した場合、以前の再生成版を「最新」と誤表示しない。 */
  const progressOf = (key: string) => {
    const initialVersion = latestGeneratedVersion(key, 'initial');
    const regenVersion = latestGeneratedVersion(key, 'regenerated');
    const latestForDept = [...state.drafts].reverse().find((draft) => draft.generatedDepartmentKeys?.includes(key));
    const autoPilotDraft = latestForDept?.source === 'autopilot';
    const hasInitial = initialVersion > 0 || autoPilotDraft;
    const hasRegen = initialVersion > 0 && regenVersion > initialVersion;
    // 全社一括確定でも、再生成案のない部門を『PDF出力可』と誤表示しない。
    // 正式に確定済みの部門は、別の部門の作業を始めても確定表示・確定版の閲覧・PDFを保つ。修正の作業中（revisingDept）だけ編集に戻す
    const official = departments.find((dept) => departmentKeyOf(dept as unknown as AnyRecord) === key);
    const autoPilotConfirmed = autoPilotDraft && confirmedInScope(key) &&
      state.drafts.some((draft) => draft.source === 'autopilot' && draft.newProjects.some((candidate) => {
        if (candidate.departmentKey !== key) return false;
        const linked = linkedProjectOf(official ? [official] : [], candidate.candidateId);
        if (!linked || !isProjectActive(linked)) return false;
        const decision = state.projectSelections.find((selection) => selection.candidateId === candidate.candidateId)?.decision;
        const judgment = confirmedJudgmentOf(state.confirmedJudgments, 'project', key, candidate.candidateId);
        return decision === 'applied' || judgment?.decision === 'adopted';
      }));
    const deptConfirmed = hasInitial && (hasRegen || autoPilotConfirmed) && confirmedInScope(key) && !revisingDept[key];
    const current: Phase = !hasInitial ? 1 : deptConfirmed ? 6 : !hasRegen ? 1 : 4;
    return { hasInitial, hasRegen, autoPilotConfirmed, deptConfirmed, current, autoPilotDraft: autoPilotDraft ? latestForDept : undefined };
  };

  /* 表示中の段階。閲覧できる段階だけを、利用者の選択として採る（それ以外は作業の進み具合の段階） */
  const phaseOf = (key: string, progress: ReturnType<typeof progressOf>): Phase => {
    const requested = viewByDept[key];
    // 確定済みのSTEP4は確定完了画面（Phase6）。採否の変更を始めた部門だけ採否画面を開く
    if (progress.deptConfirmed && (progress.autoPilotConfirmed || requested === 5)) return 6;
    const allowed =
      requested === 1 ||
      (requested === 2 && progress.hasInitial) ||
      ((requested === 4 || requested === 5) && progress.hasRegen) ||
      (requested === 6 && progress.deptConfirmed);
    return requested !== undefined && allowed ? requested : progress.current;
  };

  /* 段階の移動。編集中の内容が残る場合は、保存せずに移動するかを確認する */
  const goToPhase = (key: string, phase: Phase, revise = false) => {
    const hasUnsaved = (docDraft !== null && docDraft.deptKey === key) || candEdit !== null;
    if (hasUnsaved && !window.confirm('保存していない編集があります。移動すると、この編集内容は破棄されます。移動しますか？')) return;
    sixFlushRef.current[key]?.();
    if (docDraft?.deptKey === key) setDocDraft(null);
    setCandEdit(null);
    setRevisingDept((prev) => ({ ...prev, [key]: revise }));
    setViewByDept((prev) => ({ ...prev, [key]: phase }));
  };

  /* CEOチャットの相談文脈。6問の画面（STEP2・3）は QuestionStepper が登録するため、ここでは外す（同じ画面で2件登録すると一方が隠れるため）。 */
  const focusDeptIndex = tab.startsWith('dept:') ? Number(tab.slice(5)) : -1;
  const focusDept = focusDeptIndex >= 0 ? departments[focusDeptIndex] : undefined;
  const focusDeptKey = focusDept ? departmentKeyOf(focusDept as unknown as AnyRecord) : null;
  const focusPhase = focusDeptKey ? phaseOf(focusDeptKey, progressOf(focusDeptKey)) : null;
  useConsultFocus(
    'stage3-strategy-book',
    focusDept && focusDeptKey && focusPhase !== null && focusPhase !== 2 && focusPhase !== 3
      ? deptConsultFocus({ dept: focusDept, deptKey: focusDeptKey, phase: focusPhase, state, docDraft, candEdit })
      : null,
  );
  useConsultFocus(
    'stage3-strategy-book-compare',
    tab === 'compare' ? compareConsultFocus({ state, results, editingProposal }) : null,
  );

  const scopeCount = adjustmentDepartmentCountOf(departments, state) ?? departments.length;
  const workGaps = departmentWorkGapsOf(departments, state);
  const scopeKeys = scopeKeySetOf(state, departments);
  const scopeDepartments = departments.filter((d) => scopeKeys.has(departmentKeyOf(d as unknown as AnyRecord)));
  const outOfScopeDepartments = departments.filter((d) => !scopeKeys.has(departmentKeyOf(d as unknown as AnyRecord)));
  const scopeBlocker = scopeEmptyBlockerOf(departments, state) ?? unwrittenStrategyBlockerOf(workGaps);
  const confirmedScopeNames = departments.filter((d) => confirmedKeys.has(departmentKeyOf(d as unknown as AnyRecord))).map((d) => d.name);
  const partialConfirm = confirmedScopeNames.length < departments.length;
  // 確定対象は、押した時点で画面に反映し、保存は1回ずつ後から行う（操作の遅れと保存の競合を避ける）
  const shownScopeKeys = scopeDraft ? new Set(scopeDraft) : scopeKeys;
  const runScopeSaves = async () => {
    scopeRunningRef.current = true;
    try {
      while (scopeDesiredRef.current !== null) {
        const target = scopeDesiredRef.current;
        scopeDesiredRef.current = null;
        await decisionRunRef.current;
        const base = latestStateRef.current;
        await save(reopen(outdateAnalysis(base, { ...base, scopeDepartmentKeys: target })), '確定対象を保存できませんでした。');
        // 保存できなかったときは、保存済みの対象の表示に戻す（保存済みの状態は変えない）
        if (scopeDesiredRef.current === null) setScopeDraft(null);
      }
    } finally {
      scopeRunningRef.current = false;
    }
  };
  const toggleScope = (key: string) => {
    const next = departments
      .map((d) => departmentKeyOf(d as unknown as AnyRecord))
      .filter((k) => (k === key ? !shownScopeKeys.has(k) : shownScopeKeys.has(k)));
    scopeDesiredRef.current = next;
    setScopeDraft(next);
    if (!scopeRunningRef.current) void runScopeSaves();
  };
  const judgments = judgmentSummaryOf(state, scopeKeys);
  // 再検証の結果が今の計画に対して有効なときだけ、未判断の候補を確定の条件にする。無い・古い結果は、確定の操作の中で再検証する
  const verificationFresh = !!state.verification && state.verification.basisKey === planBasisKey(state);
  const verificationUndecided = verificationFresh ? verificationUndecidedCount(state.verification, state.verificationDecisions, scopeKeys) : 0;
  const verificationBlock =
    scopeCount >= 2 && verificationUndecided > 0
      ? `再検証で見つかった重複・不整合の候補が${verificationUndecided}件あります。採用するか、採用しないかを選んでから確定してください。`
      : null;

  const confirmBlocker = !canEdit
    ? '確定・反映は管理者・管理職のみ行えます'
    : !stage2Ready
      ? (stage2.status === 'loading' ? '読み込み中です' : 'STAGE2の確定後に確定できます')
      : state.drafts.length === 0
        ? '先に、部門の戦略書のたたき台を作成してください'
        : scopeBlocker ??
          adoptedOutsideScopeBlockerOf(state, scopeKeys) ??
          (scopeCount < 2 ? departmentWorkBlockerOf(workGaps) : null) ??
          analysisBlockerOf(scopeCount, state.analysis) ??
          verificationBlock ??
          (decisionsUnsaved ? DECISIONS_UNSAVED_MESSAGE : scopeDraft !== null ? SCOPE_SAVING_MESSAGE : judgmentBlockerOf(judgments));

  const confirmResultNote = confirmResult && (
    <p
      role={confirmResult.tone === 'ok' ? 'status' : 'alert'}
      className={`rounded-lg px-3 py-2 text-sm font-semibold ${
        confirmResult.tone === 'ok' ? 'bg-success-soft text-success' : 'bg-caution-soft text-caution'
      }`}
    >
      {confirmResult.message}
    </p>
  );

  // 追加の調整案がある間は、判断済みの初回候補を折りたたむ
  const hasAdditional = verificationFresh && (state.verification?.candidates.length ?? 0) > 0;
  const decidedCandidateCount = (state.analysis?.candidates ?? []).filter(
    (c) => touchesScope(c.departments, scopeKeys) && !!state.candidateDecisions[c.id],
  ).length;

  const renderCandidate = (c: AdjustmentCandidate, idx: number) => {
    const decision = state.candidateDecisions[c.id];
    const save = rowSave(`cand:${c.id}`);
    const proposal = proposalOf(c.id);
    const shown = proposal ? showText(proposal.edited ?? proposal.proposal) : '';
    const isEditing = editingProposal?.candidateId === c.id;
    const filledCount = c.dialogueTopics.filter((t) => (results[dialogueKey(c.id, t)] ?? '').trim() !== '').length;
    return (
      <li key={c.id} className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <p className="text-xs text-zinc-500">
              {idx + 1}. {ADJUSTMENT_KIND_LABEL[c.kind]}・{c.departments.map((d) => d.name).join('・')}
            </p>
            <p className="font-semibold text-zinc-900">{showText(c.title)}</p>
          </div>
          <Chip tone={decision === 'adopted' ? 'ok' : 'neutral'}>{decision ? CANDIDATE_LABEL[decision] : '未判断'}</Chip>
        </div>

        {proposal ? (
          <p className="whitespace-pre-wrap text-sm leading-6 text-zinc-900">{shown}</p>
        ) : (
          <p className="text-sm text-zinc-600">AI調整案はまだありません。</p>
        )}

        {isEditing ? (
          <div className="space-y-2">
            <p className="text-xs text-zinc-600">
              調整案を修正します。採用すると、この内容で変更案を作ります。
            </p>
            <textarea
              value={(editingProposal?.text ?? '')}
              onChange={(e) => setEditingProposal({ candidateId: c.id, text: e.target.value })}
              maxLength={600}
              rows={5}
              disabled={!canOperate}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => saveProposalEdit(c.id, (editingProposal?.text ?? ''))}
                disabled={!canOperate || (editingProposal?.text ?? '').trim() === ''}
                className="rounded-full h-8 px-3 text-xs"
              >
                修正を保存
              </Button>
              {proposal?.edited && (
                <Button
                  variant="outline"
                  onClick={() => saveProposalEdit(c.id, null)}
                  disabled={!canOperate}
                  className="rounded-full h-8 px-3 text-xs"
                >
                  AIの案に戻す
                </Button>
              )}
              <Button variant="outline" onClick={() => setEditingProposal(null)} className="rounded-full h-8 px-3 text-xs">
                やめる
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceButton
              selected={!save.saving && decision === 'adopted'}
              tone="adopt"
              onClick={() => decideCandidate(c.id, 'adopted')}
              disabled={!canOperate || !proposal || save.saving || outsideScopeNamesOf(c.departments, scopeKeys).length > 0}
            >
              採用する
            </ChoiceButton>
            <ChoiceButton
              selected={!save.saving && decision === 'rejected'}
              tone="reject"
              onClick={() => decideCandidate(c.id, 'rejected')}
              disabled={!canOperate || save.saving}
            >
              採用しない
            </ChoiceButton>
            {outsideScopeNamesOf(c.departments, scopeKeys).length > 0 && (
              <span className="text-xs text-zinc-600">
                対象外の{outsideScopeNamesOf(c.departments, scopeKeys).join('・')}にも変更が及ぶため、採用できません（対象に含めると採用できます）
              </span>
            )}
            {proposal && canOperate && !save.saving && (
              <button
                type="button"
                onClick={() => setEditingProposal({ candidateId: c.id, text: shown })}
                className="px-1 text-xs text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
              >
                調整案を修正する
              </button>
            )}
            <SaveStatus {...save} />
          </div>
        )}

        <details className="rounded-lg bg-zinc-50 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-semibold text-zinc-700">詳細を見る</summary>
          <div className="mt-3 space-y-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-zinc-500">AIが見つけた問題（事実・仮説を含む）</p>
              <p className="whitespace-pre-wrap text-zinc-800">{showText(c.summary)}</p>
            </div>
            {proposal && (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-zinc-500">AI調整案（全文）</p>
                <p className="whitespace-pre-wrap text-zinc-800">{shown}</p>
              </div>
            )}
            {proposal && proposal.changes.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-zinc-500">具体的な変更対象と変更内容（確定前の案）</p>
                <ul className="list-disc pl-5 text-xs text-zinc-700">
                  {proposal.changes.map((ch, i) => {
                    const dept = c.departments.find((d) => d.departmentKey === ch.departmentKey)?.name ?? '';
                    const plan = ch.projectId
                      ? c.planRefs.find((r) => r.departmentKey === ch.departmentKey && r.projectId === ch.projectId)?.projectTitle
                      : undefined;
                    return (
                      <li key={i}>
                        {dept}
                        {plan ? `「${plan}」` : ''}（{PROPOSAL_ITEM_LABEL[ch.item]}）：{showText(ch.change)}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <div className="space-y-1">
              <p className="text-xs font-semibold text-zinc-500">関係する部門と計画</p>
              <ul className="list-disc pl-5 text-xs text-zinc-700">
                {c.planRefs.map((r) => (
                  <li key={`${r.departmentKey}-${r.projectId}`}>
                    {r.departmentName}：{r.projectTitle}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold text-zinc-500">
                関係部門の話し合い結果（任意の記録・{filledCount}/{c.dialogueTopics.length}件入力済み）
              </p>
              {c.dialogueTopics.map((topic) => {
                const key = dialogueKey(c.id, topic);
                return (
                  <div key={key} className="space-y-1">
                    <label className="text-sm">{showText(topic)}</label>
                    <textarea
                      value={results[key] ?? ''}
                      onChange={(e) => setResults((prev) => ({ ...prev, [key]: e.target.value }))}
                      placeholder="関係部門の話し合いの結果（空欄のままでも構いません）"
                      rows={2}
                      maxLength={1000}
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </details>
      </li>
    );
  };

  const isVerificationDecided = (c: AdjustmentCandidate) => !!verificationDecisionOf(c, state.verificationDecisions);
  const undecidedVerificationCount = (state.verification?.candidates ?? []).filter(
    (c) => verificationActionable(c) && !isVerificationDecided(c),
  ).length;
  const decidedVerificationCount = (state.verification?.candidates ?? []).filter((c) => isVerificationDecided(c)).length;

  const renderVerificationItem = (c: AdjustmentCandidate, idx: number) => {
    const key = verificationIssueKey(c);
    const choice = verificationDecisionOf(c, state.verificationDecisions);
    const concrete = verificationActionable(c);
    const full = (state.analysis?.candidates.length ?? 0) >= MAX_CANDIDATES;
    const save = rowSave(`vr:${key}`);
    return (
      <li key={key} className="space-y-2 rounded-lg bg-white p-3">
        <p className="text-xs text-zinc-500">
          {idx + 1}. {ADJUSTMENT_KIND_LABEL[c.kind]}・{c.departments.map((d) => d.name).join('・')}
        </p>
        <p className="font-semibold text-zinc-900">{showText(c.title)}</p>
        <p className="text-xs text-zinc-600">対象の計画：{c.planRefs.map((r) => showText(`${r.departmentName}「${r.projectTitle}」`)).join('、')}</p>
        <p className="whitespace-pre-wrap text-sm text-zinc-800">{showText(c.summary)}</p>
        {concrete ? (
          <div className="flex flex-wrap items-center gap-2">
            {(['adopted', 'rejected'] as const).map((d) => (
              <ChoiceButton
                key={d}
                selected={!save.saving && choice === d}
                tone={d === 'adopted' ? 'adopt' : 'reject'}
                onClick={() => decideVerification(c, d)}
                disabled={!canOperate || save.saving || (d === 'adopted' && full && choice !== 'adopted')}
              >
                {d === 'adopted' ? '採用する' : '採用しない'}
              </ChoiceButton>
            ))}
            {full && choice !== 'adopted' && <span className="text-xs text-zinc-600">部門間の調整の候補が上限のため、採用できません</span>}
            <SaveStatus {...save} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceButton
              selected={!save.saving && choice === 'rejected'}
              tone="reject"
              onClick={() => decideVerification(c, 'rejected')}
              disabled={!canOperate || save.saving}
            >
              確認済みにする
            </ChoiceButton>
            <span className="text-xs text-zinc-600">具体的な対応先がない指摘です。確認済みにすれば、確定を止めません。</span>
            <SaveStatus {...save} />
          </div>
        )}
      </li>
    );
  };

  /* 確定の内容は件数を中心に示し、事業・部門ごとの内訳は折りたたむ。確定の処理は全社を対象にするため、件数も全社で数える */
  const renderConfirmSummary = () => {
    const rows = departments.map((d) => {
      const k = departmentKeyOf(d as unknown as AnyRecord);
      const items = state.selections.filter((s) => s.departmentKey === k && s.decision === 'applied');
      const adopted = state.projectSelections.filter((p) => p.departmentKey === k && p.decision === 'applied').length;
      const edits = state.projectEdits.filter((e) => e.departmentKey === k).length;
      const removals = state.projectRemovals.filter((r) => r.departmentKey === k).length;
      const itemNames = [
        ...new Set(items.map((s) => (DEPT_PROPOSAL_ITEMS as Record<string, { label: string }>)[s.item]?.label ?? s.item)),
      ];
      return { key: k, name: d.name, items: items.length, itemNames, adopted, edits, removals };
    });
    const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + pick(r), 0);
    const verificationCount = (decision: 'adopted' | 'rejected') =>
      verificationFresh ? (state.verification?.candidates.filter((c) => verificationDecisionOf(c, state.verificationDecisions) === decision).length ?? 0) : 0;
    return (
      <div className="space-y-2 text-sm text-zinc-900">
        <p className="font-semibold">
          確定する内容：文章の変更 {sum((r) => r.items)}項目・新規プロジェクトの採用 {sum((r) => r.adopted)}件・既存プロジェクトの編集 {sum((r) => r.edits)}件・計画から外す {sum((r) => r.removals)}件
        </p>
        <p className="text-xs text-zinc-700">
          部門間調整：採用 {judgments.adjustments.adopted}件・不採用 {judgments.adjustments.rejected}件・未判断 {judgments.adjustments.undecided}件
          {verificationFresh && (state.verification?.candidates.length ?? 0) > 0 && (
            <>
              {' '}／ 再検証の候補：採用 {verificationCount('adopted')}件・不採用 {verificationCount('rejected')}件・未判断 {verificationUndecided}件
            </>
          )}
        </p>
        <details className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-700">
          <summary className="cursor-pointer font-semibold text-zinc-800">事業・部門ごとの内訳を見る</summary>
          <div className="mt-2 space-y-1">
            {rows.map((r) => (
              <p key={r.key}>
                <span className="font-semibold text-zinc-900">{r.name}</span>：文章の変更 {r.items}項目{r.itemNames.length > 0 ? `（${r.itemNames.join('・')}）` : ''}・新規プロジェクトの採用 {r.adopted}件・既存プロジェクトの編集 {r.edits}件・計画から外す {r.removals}件
              </p>
            ))}
            <p>
              新規候補：採用 {judgments.projects.adopted}件・保留 {judgments.projects.deferred + judgments.projects.undecided}件（選ばなかった候補は保留として残ります）
            </p>
            {legacySettled && legacySettled.applied + legacySettled.discarded > 0 && (
              <p className="rounded bg-white px-2 py-1">
                以前の方式で残っていた未判断の変更案を整理しました：戦略書の表示どおりに反映 {legacySettled.applied}件・正式データと合わないため反映しない {legacySettled.discarded}件
              </p>
            )}
          </div>
        </details>
      </div>
    );
  };

  /* 確定後の完了表示。確定の内容や件数は出さず、次の一歩（STAGE4）と閲覧・修正の入口だけを置く */
  const renderCompletion = () => (
    <section className="space-y-6 py-10 text-center">
      <CheckCircle2 className="mx-auto h-14 w-14 text-blue-600" aria-hidden="true" />
      <div className="space-y-2">
        <h3 className="text-xl font-semibold text-zinc-900">事業・部門戦略が確定しました</h3>
        {partialConfirm && (
          <p className="text-sm text-zinc-700">
            確定済みの事業・部門：{confirmedScopeNames.join('・')}（他の事業・部門は作業中のまま残っています）
          </p>
        )}
        <p className="text-sm text-zinc-700">次は、戦略を具体的な行動に変えていきましょう。</p>
      </div>
      <div className="flex flex-col items-center gap-3">
        <Link href="/okr" className="rounded-full bg-accent-action px-6 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover">
          STAGE4 実行計画へ進む
        </Link>
        <div className="flex flex-wrap items-center justify-center gap-4 text-sm">
          <button
            type="button"
            onClick={() => {
              setConfirmedView('detail');
              setTab('dept:0');
            }}
            className="text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
          >
            戦略書・PDFを見る
          </button>
          <button
            type="button"
            disabled={!canOperate || departments.length === 0}
            onClick={() => {
              setConfirmedView('detail');
              setTab('dept:0');
              goToPhase(departmentKeyOf(departments[0] as unknown as AnyRecord), 4, true);
            }}
            className="text-zinc-600 underline underline-offset-2 hover:text-zinc-900 disabled:opacity-50"
          >
            戦略書を修正する
          </button>
        </div>
      </div>
    </section>
  );


  const renderDepartment = (i: number) => {
    const dept = departments[i];
    if (!dept) return <p className="text-sm text-gray-600">部門が見つかりません。</p>;
    const key = departmentKeyOf(dept as unknown as AnyRecord);
    const progress = progressOf(key);
    const effective = phaseOf(key, progress);
    const showPhase = (phase: Phase) => goToPhase(key, phase);
    const reviseJudgments = () => goToPhase(key, 5, true);
    const latestInitial = [...state.drafts].reverse().find((d) => d.kind === 'initial' && (d.generatedDepartmentKeys ?? []).includes(key));
    const latestRegen = progress.hasRegen ? [...state.drafts].reverse().find((d) => d.kind === 'regenerated' && (d.generatedDepartmentKeys ?? []).includes(key)) : undefined;
    const initialDept = latestInitial?.departments.find((x) => departmentKeyOf(x as unknown as AnyRecord) === key);
    const projs = state.projectSelections.filter((p) => p.departmentKey === key);
    /* 採否の表示。作業版で今回選んだ判断を優先し、それ以外は確定時の記録を示す（保留のままの候補は作業版の値） */
    const judgedDecisionOf = (p: ProjectSelection): ProjectSelection['decision'] => {
      const working = choiceOf(`proj:${p.candidateId}`, p.decision) ?? p.decision;
      if (working === 'applied' || working === 'discarded') return working;
      const recorded = confirmedJudgmentOf(state.confirmedJudgments, 'project', key, p.candidateId);
      if (recorded?.decision === 'adopted') return 'applied';
      if (recorded?.decision === 'rejected') return 'discarded';
      return working;
    };
    const officialProjects = ((dept.projects ?? []) as unknown as AnyRecord[]).filter((p) => isProjectActive(p));
    /* 文書に出るのは採用（反映）された変更だけ。それ以外の項目は、正式データの現在の値を表示する */
    const selOf = (item: DeptProposalItem) => state.selections.find((s) => s.departmentKey === key && s.item === item && s.decision === 'applied');
    const baseOf = (item: DeptProposalItem) => currentItemValues(dept as unknown as AnyRecord, item);
    const collabInter = linesOf(selOf('collab')?.proposed.interDeptCollab ?? baseOf('collab').interDeptCollab).map(showText);
    const collabIntra = linesOf(selOf('collab')?.proposed.intraDeptCollab ?? baseOf('collab').intraDeptCollab).map(showText);
    const docFor = (draft: StrategyDraft | undefined): StrategyDocumentProps | null => {
      if (!draft) return null;
      const draftDept = draft.departments.find((x) => departmentKeyOf(x as unknown as AnyRecord) === key);
      const docText = (item: DeptProposalItem) => {
        const key0 = DEPT_PROPOSAL_ITEMS[item].keys[0];
        return linesOf(selOf(item)?.proposed[key0] ?? baseOf(item)[key0]).map(showText);
      };
      const candidateProjects = draft.newProjects.map((n) => n.project as AnyRecord);
      /* 確定後は正式データのプロジェクトを表示する（確定で外れた計画を残さないため）。確定前は草案の内容に、作業版の編集を重ねる。 */
      const sourceProjects = (state.status === 'confirmed' ? officialProjects : (draftDept?.projects ?? [])) as unknown as DraftProjectInput[];
      const projects: DocProject[] = sourceProjects.map((p) => {
        const d = projectDetailOf(p, { official: officialProjects, candidates: candidateProjects });
        const id = stableIdText((p as unknown as AnyRecord).id);
        const edit = id === null ? undefined : state.projectEdits.find((e) => e.departmentKey === key && e.projectId === id);
        const removed = id !== null && state.projectRemovals.some((r) => r.departmentKey === key && r.projectId === id);
        const shownOrNull = (v: string | null | undefined) => (v == null ? null : showText(v));
        const doc: DocProject = {
          title: showText(edit ? edit.fields.title : d.title),
          origin: d.origin,
          group: d.group,
          objective: d.okrs[0]?.objective ? showText(d.okrs[0].objective) : null,
          purpose: shownOrNull(edit ? edit.fields.reason : d.purpose),
          hypothesis: shownOrNull(edit ? edit.fields.hypothesis : d.hypothesis),
          summary: shownOrNull(edit ? edit.fields.description : d.summary),
          partner: d.partnerDepartment,
          goals: [...new Set([...d.okrs.flatMap((o) => o.keyResults), ...d.kpis])].map(showText),
          id: id ?? undefined,
          removed,
        };
        if (id !== null && removed) {
          doc.action = (
            <Button variant="outline" onClick={() => void restoreProject(key, id, d.title)} disabled={!canOperate} className="rounded-full h-7 px-3 text-xs">
              元に戻す
            </Button>
          );
        }
        return doc;
      });
      return {
        departmentName: dept.name,
        versionLabel: progress.deptConfirmed
          ? draft === latestRegen
            ? `版 ${draft.version}・確定版`
            : `版 ${draft.version}・過去の草案（確定版ではありません）`
          : '',
        texts: {
          mission: docText('mission'),
          missionDescription: docText('missionDescription'),
          currentPosition: docText('currentPosition'),
          strategicRole: docText('strategicRole'),
          keyIssues: docText('keyIssues'),
          intraCollab: collabIntra,
          interCollab: collabInter,
          alignmentRiskPoints: docText('alignmentRiskPoints'),
          reviewSummary: docText('reviewSummary'),
          stopList: docText('stopList'),
          riskNotes: docText('riskNotes'),
        },
        projects,
      };
    };
    const initialDoc = docFor(latestInitial);
    const regenDoc = docFor(latestRegen);
    const currentDoc = docFor(latestRegen ?? (progress.autoPilotConfirmed ? progress.autoPilotDraft : undefined) ?? latestInitial);
    const oldVersionRows = DOC_FIELDS.map((f) => ({
      f,
      text: linesOf(baseOf(f.item)[DEPT_PROPOSAL_ITEMS[f.item].keys[0]]).map(showText).join(f.lines ? '\n' : ''),
    })).filter((r) => r.text.trim() !== '');
    /* 編集中は、項目を押すとその場で直せる（STAGE4の計画書と同じ操作）。通常表示では編集欄を出さない。 */
    const editingHere = docDraft !== null && docDraft.deptKey === key;
    const draftHere = editingHere ? docDraft.texts : null;
    const draftProjects = editingHere ? docDraft.projects : null;
    const startDocEdit = () => setDocDraft({ deptKey: key, texts: textDraftOf(regenDoc), projects: editableProjectDraftsOf(regenDoc) });
    const regenShown: StrategyDocumentProps | null =
      regenDoc && draftProjects
        ? {
            ...regenDoc,
            projects: regenDoc.projects.map((p) => {
              if (!p.id || p.removed || !draftProjects[p.id]) return p;
              const id = p.id;
              const value = draftProjects[id];
              const setField = (field: keyof ProjectTextDraft, v: string) =>
                setDocDraft((prev) =>
                  prev && prev.deptKey === key ? { ...prev, projects: { ...prev.projects, [id]: { ...prev.projects[id], [field]: v } } } : prev,
                );
              return {
                ...p,
                editor: (
                  <div className="space-y-3">
                    <EditableBlock label="プロジェクト名" value={value.title} mode="edit" multiline={false} className="text-sm font-semibold text-zinc-900" onChange={(v) => setField('title', v)} />
                    <EditableBlock label="目的・選定理由" value={value.reason} mode="edit" className="whitespace-pre-wrap text-[15px] leading-7 text-zinc-800" onChange={(v) => setField('reason', v)} />
                    <EditableBlock label="取り組み内容" value={value.description} mode="edit" className="whitespace-pre-wrap text-[15px] leading-7 text-zinc-800" onChange={(v) => setField('description', v)} />
                    <EditableBlock label="成果仮説" value={value.hypothesis} mode="edit" className="whitespace-pre-wrap text-[15px] leading-7 text-zinc-800" onChange={(v) => setField('hypothesis', v)} />
                    <p className="text-xs text-zinc-500">KPI・目標（この画面では変わりません）：{p.goals.length > 0 ? p.goals.join('、') : 'なし'}</p>
                  </div>
                ),
                action: (
                  <Button variant="outline" onClick={() => void removeProject(key, id, p.title)} disabled={isBusy} className="rounded-full h-7 px-3 text-xs">
                    計画から外す
                  </Button>
                ),
              };
            }),
          }
        : regenDoc;
    const regenEdit: Partial<Record<TextItemKey, SectionEdit>> | undefined = draftHere
      ? (Object.fromEntries(
          ALL_TEXT_KEYS.map((k) => [
            k,
            {
              action: null,
              editor: (
                <EditableBlock
                  label={TEXT_LABEL[k]}
                  value={draftHere[k] ?? ''}
                  mode="edit"
                  multiline
                  className="whitespace-pre-wrap text-[15px] leading-7 text-zinc-800"
                  onChange={(v) => setDocDraft((prev) => (prev && prev.deptKey === key ? { ...prev, texts: { ...prev.texts, [k]: v } } : prev))}
                />
              ),
            },
          ]),
        ) as Partial<Record<TextItemKey, SectionEdit>>)
      : undefined;
    const exportDeptPdf = () => {
      const task = progress.deptConfirmed
        ? onExportDepartment(dept.name, { confirmedAt: state.confirmed?.confirmedAt })
        : currentDoc
          ? onExportDepartment(dept.name, { working: currentDoc })
          : null;
      void task?.catch(() => setNotice('PDFを出力できませんでした。時間をおいて再度お試しください。'));
    };
    const isOpen = (...phases: Phase[]) => phases.includes(effective);
    const sectionClass = 'rounded-xl border border-zinc-200 bg-white';
    const summaryClass = 'border-b border-zinc-100 px-4 py-3 text-sm font-semibold text-zinc-900';
    return (
      <section className="space-y-4">
        <header className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-[22px] font-semibold leading-tight text-zinc-900">{dept.name}の戦略書</h3>
            {progress.hasInitial && (
              <Button
                variant="outline"
                onClick={exportDeptPdf}
                disabled={busy === 'confirm' || editingHere}
                className="rounded-full h-8 px-3 text-xs"
              >
                {progress.deptConfirmed ? 'PDF出力（確定版）' : 'PDF出力（未確定版）'}
              </Button>
            )}
          </div>
          {editingHere && (
            <p className="rounded-lg bg-caution-soft px-3 py-2 text-xs text-caution">
              編集中のためPDFは出力できません。「編集を保存」か「編集をやめる」を押してから、出力してください。
            </p>
          )}
          {!(progress.autoPilotConfirmed && !progress.hasRegen && effective === 6) && (
          <nav className="py-2" aria-label="戦略書の作業手順">
            <ol className="flex items-start">
              {STEPS.map((s, idx) => {
                const enabled =
                  s.phase === 1 ||
                  (s.phase === 2 && progress.hasInitial) ||
                  ((s.phase === 4 || s.phase === 5) && progress.hasRegen) ||
                  (s.phase === 5 && progress.deptConfirmed);
                const active = s.phase === (effective === 6 ? 5 : effective);
                const done = !active && (s.phase === 1 ? progress.hasInitial : s.phase === 2 ? progress.hasRegen : progress.deptConfirmed);
                const circleCls = active
                  ? 'border-2 border-accent-action bg-white text-accent-action'
                  : done
                    ? 'border border-bluegray bg-bluegray text-white'
                    : enabled
                      ? 'border border-bluegray-light bg-white text-bluegray'
                      : 'border border-zinc-200 bg-white text-zinc-400';
                const labelCls = active
                  ? 'font-semibold text-accent-action'
                  : enabled
                    ? 'text-bluegray'
                    : 'text-zinc-400';
                return (
                  <li key={s.phase} className="relative flex min-w-0 flex-1 flex-col items-center">
                    {idx < STEPS.length - 1 && (
                      <span
                        aria-hidden="true"
                        className={`absolute left-1/2 top-4 h-px w-full ${done ? 'bg-bluegray' : 'bg-bluegray-light'}`}
                      />
                    )}
                    <button
                      type="button"
                      disabled={!enabled || decisionsUnsaved}
                      aria-current={active ? 'step' : undefined}
                      aria-label={`${s.label}：${s.title}`}
                      onClick={() => showPhase(s.phase)}
                      className="relative z-10 flex w-full flex-col items-center gap-2 px-1 transition-colors disabled:cursor-not-allowed"
                    >
                      <span className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold ${circleCls}`}>
                        {done ? <Check className="h-4 w-4" aria-hidden="true" /> : idx + 1}
                      </span>
                      <span className={`text-center text-[13px] leading-5 ${labelCls}`}>
                        {s.label}：{s.title}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
          )}
          {isOpen(1) && progress.hasInitial && initialDept && !progress.hasRegen && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-y border-zinc-200 py-4">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-zinc-900">戦略書の原案が完成しました。</p>
                <p className="text-sm text-zinc-700">内容を確認し、STEP2へ進んでください。</p>
              </div>
              <Button onClick={() => showPhase(2)} className="h-10 rounded-full px-5">
                STEP2へ進む
              </Button>
            </div>
          )}
          {isOpen(5) && !progress.deptConfirmed && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-y border-zinc-200 py-4">
              <p className="text-sm font-semibold text-zinc-900">実行する重点プロジェクトを選んでください。</p>
              <Button onClick={() => setTab('compare')} className="h-10 rounded-full px-5">
                部門間調整へ進む
              </Button>
            </div>
          )}
          {progress.deptConfirmed && (
            <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent-ink">
              次の操作：確定済みです。下の「確定版PDFを出力」と、確定した計画からのSTAGE4への移動を使えます。
            </p>
          )}
          {state.verification && state.verification.basisKey === planBasisKey(state) && state.verification.changeCount > 0 && (
            <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-800">
              調整後の再検証：
              {state.verification.candidates.length === 0
                ? '採用した変更による重複・不整合は見つかりませんでした。'
                : `重複・不整合の候補が${state.verification.candidates.length}件あります（「部門間の調整」タブで確認できます）。`}
            </p>
          )}
        </header>

        {isOpen(1) && !(progress.hasInitial && initialDept) && (
        <section className="flex flex-col items-center gap-6 py-6 text-center">
          <p className="text-sm text-zinc-700">全社戦略をもとに、AIが事業・部門戦略の原案を作成します。</p>
          <div className="flex flex-col items-center gap-2">
            <Button
              onClick={() => generateFor([i], 'initial')}
              disabled={!!genBlocker}
              className="h-12 min-w-[16rem] rounded-full px-8 text-base"
            >
              AIで戦略書を作成
            </Button>
            {reasonLine(genBlocker)}
          </div>
        </section>
        )}

        {isOpen(1) && progress.hasInitial && initialDept && (
        <section className="space-y-4">
          {progress.hasRegen && (
            <p className="rounded-lg bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-800">
              これは最初の版です。現在の戦略書はSTEP3で確認・編集できます。
            </p>
          )}
          {initialDoc && <StrategyBookDocument {...initialDoc} />}
        </section>
        )}

        {/* ② 戦略書を読みながら6つの問いに答える → ③ 再生成 */}
        {isOpen(2, 3) && (
        <section className="space-y-4">
          <div className="flex justify-end lg:hidden">
            <button
              type="button"
              onClick={() => setQuestionsOpen((v) => !v)}
              aria-expanded={questionsOpen}
              className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50"
            >
              {questionsOpen ? '6つの問いを閉じて戦略書を読む' : '6つの問いを開く'}
            </button>
          </div>
          <div className="grid gap-8 lg:grid-cols-2 lg:items-start">
            <div className="min-w-0 lg:sticky lg:top-4 lg:max-h-[80vh] lg:overflow-y-auto lg:pr-2">
              {currentDoc && <StrategyBookDocument {...currentDoc} />}
            </div>
            <div className={`min-w-0 space-y-6 ${questionsOpen ? 'block' : 'hidden'} lg:block`}>
              {renderSixQuestions(i, (flush) => {
                if (flush) sixFlushRef.current[key] = flush;
                else delete sixFlushRef.current[key];
              })}
              <div className="space-y-3 border-t pt-4">
                <p className="text-xs text-gray-600">
                  必要な問いに回答してください。すべてに回答する必要はありません。回答が終わったら、戦略書を再生成してSTEP3へ進みます。
                </p>
                <Button
                  onClick={() => generateFor([i], 'regenerated')}
                  disabled={!!genBlocker || !progress.hasInitial}
                  className="rounded-full h-9 px-4"
                >
                  戦略書を再生成してSTEP3へ進む
                </Button>
                {reasonLine(genBlocker ?? (!progress.hasInitial ? '先に①の初回のたたき台を作成してください' : null))}
              </div>
            </div>
          </div>
        </section>
        )}

        {/* ④ 文書の編集（STEP3）。STEP4へ進む導線は、案内の横と本文の最後の2か所に置く */}
        {isOpen(4) && (
        <section className="space-y-6">
          {progress.hasRegen && (
            <div className="flex flex-wrap items-center justify-between gap-4 border-y border-zinc-200 py-4">
              <div className="space-y-1">
                <p className="text-sm font-semibold text-zinc-900">戦略書の再生成が完了しました。</p>
                <p className="text-sm text-zinc-700">内容を確認し、必要に応じて編集してください。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!editingHere && (
                  <Button
                    variant="outline"
                    onClick={startDocEdit}
                    disabled={!canOperate || docDraft !== null}
                    className="h-10 rounded-full px-5"
                  >
                    戦略書を編集
                  </Button>
                )}
                <Button onClick={() => showPhase(5)} className="h-10 rounded-full px-5">
                  STEP4へ進む
                </Button>
              </div>
            </div>
          )}
          {regenDoc && (
            <>
              {editingHere && <style>{PLAN_DOC_CSS}</style>}
              {editingHere && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-bluegray-deep">
                    修正中です。文章やプロジェクトの内容をクリックすると直せます。KPIは変わりません。「編集を保存」を押すまで、作業版には反映されません。
                  </p>
                  <div className="flex gap-2">
                    <Button
                      onClick={() => docDraft && void saveDocEdits(dept, textDraftOf(regenDoc), docDraft.texts, editableProjectDraftsOf(regenDoc), docDraft.projects)}
                      disabled={isBusy}
                      className="rounded-full h-9 px-4"
                    >
                      編集を保存
                    </Button>
                    <Button variant="outline" onClick={() => setDocDraft(null)} disabled={isBusy} className="rounded-full h-9 px-4">
                      編集をやめる
                    </Button>
                  </div>
                </div>
              )}
              <StrategyBookDocument {...(regenShown as StrategyDocumentProps)} edit={regenEdit} />
            </>
          )}
          {!progress.hasRegen ? (
            <p className="text-sm text-gray-600">③で再生成すると、ここに戦略書の変更案が表示されます。</p>
          ) : (
            <>
              {oldVersionRows.length > 0 && (
                <details className="rounded-lg bg-zinc-50 px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-semibold">旧版（現在の戦略）と比べる</summary>
                  <div className="mt-2 space-y-2">
                    {oldVersionRows.map(({ f, text }) => (
                      <div key={f.item}>
                        <div className="font-semibold text-gray-700">{f.label}</div>
                        <div className="whitespace-pre-wrap text-gray-700">{text}</div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
              <div className="flex justify-end border-t pt-4">
                <Button onClick={() => showPhase(5)} className="rounded-full h-9 px-5">
                  STEP4へ進む
                </Button>
              </div>
            </>
          )}
        </section>
        )}

        {/* STEP4：プロジェクト選択（正式確定は「部門間の調整」タブの最後で行う） */}
        {isOpen(5) && (
        <section className={sectionClass}>
          <h4 className={summaryClass}>STEP4：プロジェクト選択</h4>
          {reasonLine(operateBlocker)}
          <div className="space-y-6 border-t px-4 py-4">
            <div className="space-y-3">
              <h4 className="text-sm font-semibold">AIが提案した新規プロジェクト候補（{dept.name}）</h4>
              <p className="text-xs text-gray-600">
                これはAIの候補です。すべて採用する必要はありません。重要な2〜3件を選んでください。選ばなかった候補は消えず、保留として残ります。
              </p>
              <p className="text-xs text-gray-700">
                採用 {projs.filter((p) => judgedDecisionOf(p) === 'applied').length}件 ／ 候補 {projs.length}件
              </p>
              {projs.length > 0 && !projs.some((p) => judgedDecisionOf(p) === 'applied') && (
                <p className="text-xs text-caution">
                  採用するプロジェクトが0件です。このまま確定すると、STAGE4の実行計画が作成されない可能性があります。
                </p>
              )}
              {projs.length === 0 && <p className="text-xs text-gray-600">この部門の新規の候補プロジェクトはまだありません。</p>}
              {manualAdd && manualAdd.deptKey === key ? (
                <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
                  <label className="block text-xs text-gray-700">
                    プロジェクト名（必須）
                    <input
                      value={manualAdd.title}
                      maxLength={300}
                      onChange={(e) => setManualAdd({ ...manualAdd, title: e.target.value })}
                      className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  </label>
                  <label className="block text-xs text-gray-700">
                    目的・背景（任意）
                    <textarea
                      value={manualAdd.purpose}
                      maxLength={2000}
                      rows={2}
                      onChange={(e) => setManualAdd({ ...manualAdd, purpose: e.target.value })}
                      className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      onClick={() => void addManual(dept)}
                      disabled={!canOperate || manualAdd.title.trim() === ''}
                      className="rounded-full h-8 px-3 text-xs"
                    >
                      追加する
                    </Button>
                    <Button variant="outline" onClick={() => setManualAdd(null)} className="rounded-full h-8 px-3 text-xs">
                      やめる
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <Button
                    variant="outline"
                    onClick={() => setManualAdd({ deptKey: key, title: '', purpose: '' })}
                    disabled={!canOperate || !latest}
                    className="rounded-full h-8 px-3 text-xs"
                  >
                    ＋ プロジェクトを追加
                  </Button>
                  {handoffInput && (
                    <Button variant="outline" disabled={!canOperate || !latest || manualAdd !== null}
                      onClick={() => setManualAdd({ deptKey: key, title: handoffInput.title.slice(0, 300), purpose: handoffInput.purpose })} className="ml-2 rounded-full h-8 px-3 text-xs">
                      全社論点の内容を入力する
                    </Button>
                  )}
                  {reasonLine(!latest ? '先に、部門の戦略書のたたき台を作成してください。' : null)}
                </div>
              )}
              {projs.map((p) => {
                const c = latest?.newProjects.find((np) => np.candidateId === p.candidateId);
                const summary = showText(projectSummaryOf(state, p.candidateId));
                const editing = candEdit?.candidateId === p.candidateId;
                const linked = linkedProjectOf(departments, p.candidateId);
                const linkedActive = !!linked && isProjectActive(linked);
                const linkedExcluded = !!linked && !linkedActive;
                const shownDecision = judgedDecisionOf(p);
                const save = rowSave(`proj:${p.candidateId}`);
                return (
                  <div key={p.candidateId} className="space-y-2 rounded-xl border border-zinc-200 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{showText(p.title)}</span>
                      <Chip tone={linkedActive || shownDecision === 'applied' ? 'ok' : 'neutral'}>
                        {linkedActive
                          ? '採用中（正式データに入っています）'
                          : linkedExcluded
                            ? '計画から外した施策（採用し直せます）'
                            : shownDecision === 'pending'
                              ? '未選択（確定時は保留として残ります）'
                              : shownDecision === 'deferred'
                                ? '保留（以前の判断）'
                                : `新規の候補・${PROJECT_DECISION_LABEL[shownDecision]}`}
                      </Chip>
                      {shownDecision === 'applied' &&
                        state.projectSelections.some(
                          (o) => o.departmentKey !== key && o.decision === 'applied' && sameTitle(o.title, p.title),
                        ) && <Chip tone="warn">他の事業でも同じ内容を採用しています</Chip>}
                    </div>
                    {summary && !editing && <p className="text-xs leading-5 text-gray-700">目的：{summary}</p>}
                    {editing && candEdit ? (
                      <div className="grid gap-2 md:grid-cols-2">
                        <label className="text-xs text-gray-600">
                          題名
                          <input value={candEdit.title} onChange={(e) => setCandEdit({ ...candEdit, title: e.target.value })} className="mt-1 w-full rounded border px-2 py-1 text-sm" />
                        </label>
                        <label className="text-xs text-gray-600">
                          目的
                          <textarea value={candEdit.reason} onChange={(e) => setCandEdit({ ...candEdit, reason: e.target.value })} rows={2} className="mt-1 w-full rounded border px-2 py-1 text-sm" />
                        </label>
                        <label className="text-xs text-gray-600">
                          仮説（まだ検証していないこと）
                          <textarea value={candEdit.hypothesis} onChange={(e) => setCandEdit({ ...candEdit, hypothesis: e.target.value })} rows={2} className="mt-1 w-full rounded border px-2 py-1 text-sm" />
                        </label>
                        <label className="text-xs text-gray-600">
                          取り組み内容
                          <textarea value={candEdit.description} onChange={(e) => setCandEdit({ ...candEdit, description: e.target.value })} rows={2} className="mt-1 w-full rounded border px-2 py-1 text-sm" />
                        </label>
                        <div className="flex gap-2 md:col-span-2">
                          <Button onClick={saveCandidateEdit} className="rounded-full h-8 px-3 text-xs">
                            保存
                          </Button>
                          <Button variant="outline" onClick={() => setCandEdit(null)} className="rounded-full h-8 px-3 text-xs">
                            取り消す
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <details className="text-xs text-gray-700">
                        <summary className="cursor-pointer">仮説・取り組み内容・KPIを見る</summary>
                        <p className="mt-1">仮説：{String(c?.project.hypothesis ?? '（未設定）')}</p>
                        <p>取り組み内容：{String(c?.project.description ?? '（未設定）')}</p>
                        <p>KPI：{c && kpisOf(c.project).length > 0 ? kpisOf(c.project).join(' / ') : '（未設定）'}</p>
                        <Button
                          variant="outline"
                          disabled={!canOperate || !c}
                          onClick={() =>
                            c &&
                            setCandEdit({
                              candidateId: p.candidateId,
                              title: String(c.project.title ?? ''),
                              reason: String(c.project.reason ?? ''),
                              hypothesis: String(c.project.hypothesis ?? ''),
                              description: String(c.project.description ?? ''),
                            })
                          }
                          className="mt-2 h-7 rounded-full px-3 text-xs"
                        >
                          内容を編集
                        </Button>
                      </details>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {(['applied', 'discarded'] as const).map((d) => (
                        <ChoiceButton
                          key={d}
                          selected={!save.saving && shownDecision === d}
                          tone={d === 'applied' ? 'adopt' : 'reject'}
                          onClick={() => decideProject(p, d)}
                          disabled={!canOperate || save.saving}
                        >
                          {d === 'applied' ? '採用する' : '採用しない'}
                        </ChoiceButton>
                      ))}
                      <SaveStatus {...save} />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="space-y-3 border-t pt-4">
              <h4 className="text-sm font-semibold">他の事業・部門との調整候補（全社）</h4>
              {!analysis && <p className="text-xs text-gray-600">部門間の調整はまだ分析されていません（戦略書の編集と採否のあとに「部門間の調整」タブで分析できます）。</p>}
              {analysis && analysis.candidates.length === 0 && <p className="text-xs text-gray-600">部門間の調整候補はありません。</p>}
              {(analysis?.candidates ?? []).map((c) => {
                const decision = state.candidateDecisions[c.id];
                const save = rowSave(`cand:${c.id}`);
                return (
                  <div key={c.id} className="space-y-2 rounded-xl border border-gray-200 p-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Chip tone="neutral">{ADJUSTMENT_KIND_LABEL[c.kind]}</Chip>
                      <span className="text-gray-600">対象：{c.departments.map((d) => d.name).join('・')}</span>
                      <span className="ml-auto font-semibold text-gray-700">{decision ? `判断：${CANDIDATE_LABEL[decision]}` : '未判断'}</span>
                    </div>
                    <p className="font-semibold">{showText(c.title)}</p>
                    <p className="text-sm text-gray-700">{showText(c.summary)}</p>
                    <div className="flex flex-wrap gap-2">
                      {(['adopted', 'rejected'] as const).map((d) => (
                        <ChoiceButton
                          key={d}
                          selected={!save.saving && decision === d}
                          tone={d === 'adopted' ? 'adopt' : 'reject'}
                          onClick={() => decideCandidate(c.id, d)}
                          disabled={!canOperate || save.saving}
                        >
                          {d === 'adopted' ? '採用する' : '採用しない'}
                        </ChoiceButton>
                      ))}
                      <SaveStatus {...save} />
                    </div>
                  </div>
                );
              })}
              {analysis && analysis.candidates.length > 0 && (
                <p className="text-xs text-gray-600">話し合いの結果を入力するには「部門間調整」タブを開いてください。</p>
              )}
            </div>

            <div className="space-y-2 border-t pt-4">
              <p className="text-xs text-gray-700">
                次の操作：重点プロジェクトを選んだら、「部門間の調整」へ進んでください。全部門をまとめた正式確定は、そのタブの最後（④）で1回だけ行います。
              </p>
              <Button onClick={() => setTab('compare')} className="rounded-full h-9 px-4">
                部門間調整へ進む
              </Button>
            </div>
            <div>
              <Button variant="outline" onClick={() => showPhase(4)} className="rounded-full h-8 px-3 text-xs">
                STEP3に戻って戦略書を編集する
              </Button>
            </div>
          </div>
        </section>
        )}

        {/* 確定後：PDF出力とSTAGE4への移動（STEP4の代わりに表示する） */}
        {isOpen(6) && (
        <section className={sectionClass}>
          <h4 className={summaryClass}>この部門の確定内容</h4>
          {progress.autoPilotConfirmed && !progress.hasRegen && (
            <div className="space-y-3 px-4 py-4">
              <p className="text-sm text-zinc-700">AutoPilotで確定した部門戦略です。</p>
              {currentDoc && <StrategyBookDocument {...currentDoc} />}
            </div>
          )}
          <div className="space-y-4 border-t px-4 py-4">
            {confirmResultNote}
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={exportDeptPdf} disabled={busy === 'confirm'} className="rounded-full h-9 px-4">
                確定版PDFを出力
              </Button>
              <span className="text-xs text-zinc-600">確定した内容だけを出力します（未確定の内容は含みません）</span>
            </div>
            {projs.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <p className="text-xs font-semibold text-zinc-800">新規プロジェクトの採否（確定時の判断）</p>
                {projs.map((p) => {
                  const recorded = confirmedJudgmentOf(state.confirmedJudgments, 'project', key, p.candidateId);
                  const linked = linkedProjectOf(departments, p.candidateId);
                  const linkedActive = !!linked && isProjectActive(linked);
                  const label =
                    recorded?.decision === 'adopted'
                      ? '採用'
                      : recorded?.decision === 'rejected'
                        ? '採用しない'
                        : linkedActive
                          ? '採用中（正式データに入っています）'
                          : recorded
                            ? '未選択（保留として残しています）'
                            : '判断の記録なし（確定前の形式のため、判断は残っていません）';
                  const versionNote = recorded && recorded.draftVersion !== latest?.version ? `（版${recorded.draftVersion}時点の判断）` : '';
                  return (
                    <p key={p.candidateId} className="text-xs text-gray-700">
                      <span className="font-semibold text-zinc-900">{showText(p.title)}</span>：{label}
                      {versionNote}
                    </p>
                  );
                })}
                {(!progress.autoPilotConfirmed || progress.hasRegen) && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="outline" onClick={reviseJudgments} disabled={!canOperate} className="rounded-full h-8 px-3 text-xs">
                    採否を変更する
                  </Button>
                  <span className="text-xs text-zinc-600">変更すると、確定した内容は未確定になり、再確定が必要です</span>
                </div>
                )}
              </div>
            )}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-zinc-800">
                次の操作：確定した計画から実行計画書を作成するか、STAGE4の実行計画画面へ進めます。
              </p>
              <Link href="/okr" className="inline-flex rounded-full border border-zinc-300 bg-white px-3 py-1 text-xs font-semibold text-zinc-900 hover:bg-zinc-50">
                STAGE4（実行計画）へ進む
              </Link>
              {officialProjects.filter((p) => stableIdText(p.id) !== null).map((p) => {
                const projectId = stableIdText(p.id) as string;
                const href = `/okr?from=stage3&dept=${encodeURIComponent(dept.name)}&projectId=${encodeURIComponent(projectId)}`;
                return (
                  <div key={projectId} className="flex flex-wrap items-center gap-3 border-t pt-2 text-sm">
                    <span className="font-semibold text-zinc-900">{String(p.title ?? '')}</span>
                    <a href={href} className="rounded-full border border-zinc-300 bg-white px-3 py-1 text-xs font-semibold text-zinc-900 hover:bg-zinc-50">
                      STAGE4で実行計画書を作る
                    </a>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
        )}
      </section>
    );
  };

  // 追加の調整案を採用したら、変更案の作成と再検証を利用者の操作なしで続ける（採否の判断は利用者が済ませている）
  const pendingAutoFinalRef = useRef(false);
  useEffect(() => {
    if (!pendingAutoFinalRef.current || busy !== null || !canOperate || decisionsUnsaved) return;
    const adopted = (state.analysis?.candidates ?? []).filter((c) => state.candidateDecisions[c.id] === 'adopted');
    if (adopted.some((c) => !state.adjustmentProposals.some((p) => p.candidateId === c.id))) return;
    pendingAutoFinalRef.current = false;
    void applyAdjustments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, busy, canOperate, decisionsUnsaved]);

  const adoptedCount = (state.analysis?.candidates ?? []).filter((c) => state.candidateDecisions[c.id] === 'adopted').length;
  const decisionsComplete = judgmentBlockerOf(judgments) === null && undecidedVerificationCount === 0;
  // 採否と再検証が済み、確定の条件を満たした状態。調整案を採用したときは、変更案の作成と再検証まで済んでから確定画面へ進む
  const finalReady =
    confirmBlocker === null && (scopeCount < 2 || (verificationFresh && (adoptedCount === 0 || adjustmentsPrepared)));

  if (confirmed && confirmedView === 'summary') {
    return (
      <article className="space-y-6 rounded-2xl border border-gray-200 bg-white p-6 text-slate-900 md:p-8">
        {blockingError && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {blockingError}
          </p>
        )}
        {renderCompletion()}
      </article>
    );
  }

  return (
    <>
    {stage2.status === 'confirmed' && (
      <div className="flex justify-end">
        <Link
          href="/report/stage2-strategy"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50"
        >
          <FileText className="h-4 w-4 text-zinc-500" aria-hidden="true" />
          全社戦略PDF
        </Link>
      </div>
    )}
    <article id="stage3-strategy-book" className="scroll-mt-6 space-y-6 rounded-2xl border border-gray-200 bg-white p-6 text-slate-900 md:p-8">
      {blockingError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          <span>{blockingError}</span>
          {readCompanyId && readStrategyId && workspaceErrorCode !== 'workspace_table_missing' && (
            <Button variant="outline" onClick={() => void load()} disabled={!loaded} className="h-8 rounded-full px-3 text-xs">
              読み込みをやり直す
            </Button>
          )}
        </div>
      )}

      {latest?.source === 'autopilot' && !stage2Ready && (
        <p className="rounded-xl bg-accent-soft px-4 py-3 text-sm text-accent-ink">
          AutoPilotが作成した検討用の部門戦略案です。全社戦略と施策は未確定です。
        </p>
      )}

      {confirmed && (
        <div className="flex justify-start">
          <button
            type="button"
            onClick={() => setConfirmedView('summary')}
            className="text-sm text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
          >
            確定の完了画面に戻る
          </button>
        </div>
      )}

      {/* 事業・部門別タブ（各部門）と、全社的な「部門間調整」、管理の補助ボタン */}
      <div className="flex items-center gap-2 border-b border-zinc-200 pb-2">
        <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" aria-label="事業・部門ごとのタブ">
          {tabs.filter((t) => t.id !== 'compare').map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg px-4 text-sm transition-colors ${
                tab === t.id
                  ? 'bg-accent-soft font-semibold text-accent-ink'
                  : 'text-zinc-600 hover:bg-bluegray-mist hover:text-zinc-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>
        {tabs.filter((t) => t.id === 'compare').map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3.5 text-sm transition-colors ${
              tab === t.id
                ? 'border-accent-soft bg-accent-soft font-semibold text-accent-ink'
                : 'border-bluegray-light bg-white text-bluegray-deep hover:bg-bluegray-mist'
            }`}
          >
            {t.label}
            {analysis && analysis.candidates.length > 0 && (
              <span className="text-[11px] opacity-80">({analysis.candidates.length})</span>
            )}
          </button>
        ))}
        {canManageDepartments ? (
          <button
            type="button"
            onClick={() => setMgmtOpen((o) => !o)}
            aria-expanded={mgmtOpen}
            className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs text-zinc-500 transition-colors hover:bg-bluegray-mist hover:text-zinc-800"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            {mgmtOpen ? '事業・部門の管理を閉じる' : '事業・部門の追加・管理'}
          </button>
        ) : (
          <span className="shrink-0 text-xs text-gray-500">部門の追加・名称変更は管理者のみ行えます</span>
        )}
      </div>

      {/* 事業・部門の追加・名称変更・削除（開いたときだけ表示） */}
      {mgmtOpen && canManageDepartments && (
        <section className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
          <ul className="space-y-2">
            {departments.map((d, i) => {
              const blockers = departmentDeleteBlockers(d as unknown as AnyRecord);
              return (
                <li key={`${d.id ?? d.name}-${i}`} className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2">
                  {renaming?.index === i ? (
                    <>
                      <input
                        value={renaming.name}
                        onChange={(e) => setRenaming({ index: i, name: e.target.value })}
                        className="rounded border px-2 py-1 text-sm"
                        aria-label="新しい部門名"
                      />
                      <Button onClick={renameDept} disabled={isBusy} className="rounded-full h-7 px-3 text-xs">
                        名称を保存
                      </Button>
                      <Button variant="outline" onClick={() => setRenaming(null)} className="rounded-full h-7 px-3 text-xs">
                        取り消す
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="text-sm font-semibold">{d.name}</span>
                      <span className="text-xs text-gray-500">計画 {(d.projects ?? []).length}件</span>
                      <Button variant="outline" onClick={() => setRenaming({ index: i, name: d.name })} className="rounded-full h-7 px-3 text-xs">
                        名称を変更
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => deleteDept(i)}
                        disabled={isBusy || blockers.length > 0}
                        className="rounded-full h-7 px-3 text-xs"
                      >
                        削除
                      </Button>
                      {blockers.length > 0 && (
                        <details className="text-xs text-danger">
                          <summary className="cursor-pointer">関連データがあるため削除できません</summary>
                          <ul className="mt-1 list-disc pl-5 text-gray-700">
                            {blockers.map((b) => (
                              <li key={b}>{b}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-end gap-2 border-t pt-3">
            <label className="text-xs text-gray-600">
              新しい部門名
              <input
                value={newDeptName}
                onChange={(e) => setNewDeptName(e.target.value)}
                className="ml-2 rounded border px-2 py-1 text-sm"
                placeholder="例：研究開発部"
              />
            </label>
            <label className="text-xs text-gray-600">
              使命（任意）
              <input
                value={newDeptMission}
                onChange={(e) => setNewDeptMission(e.target.value)}
                className="ml-2 w-64 rounded border px-2 py-1 text-sm"
              />
            </label>
            <Button onClick={addDept} disabled={isBusy || !newDeptName.trim()} className="rounded-full h-8 px-4 text-xs">
              部門を追加
            </Button>
          </div>
          <p className="text-xs text-gray-500">
            削除は、承認・採用済みの計画、KPIや実行計画、進捗の記録がない部門だけ行えます。
          </p>
        </section>
      )}

      <AiStalledNotice prefix="stage3." />
      {notice && <p className="rounded-lg bg-gray-50 px-4 py-2 text-sm text-gray-800">{notice}</p>}

      {departments.length === 0 && tab !== 'compare' && (
        <section className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-5">
          <h3 className="font-semibold">最初に事業・部門を登録します</h3>
          <p className="text-sm text-zinc-700">戦略書を作る部門がありません。画面右上の「事業・部門の追加・管理」を開き、部門名を入力して「部門を追加」を押してください。</p>
        </section>
      )}

      {/* 各部門：①たたき台 → ②6問 → ③再生成 → ④文書の編集 → ⑤確定 → ⑥PDF */}
      {tab.startsWith('dept:') && departments.length > 0 && renderDepartment(Number(tab.slice(5)))}

      {/* 部門間の調整：AIの調整案を読み、候補ごとに採用するかを判断する。詳細と話し合いの記録は折りたたむ */}
      {tab === 'compare' && confirmed && (
        <p className="text-sm text-zinc-700">
          確定済みです。部門間調整の判断は、上の完了画面と各部門の確定内容に残っています。内容を直すには「戦略書を修正する」を押してください。
        </p>
      )}
      {tab === 'compare' && !confirmed && departments.length >= 2 && (
        <section className="space-y-3 rounded-xl border border-zinc-200 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-zinc-900">今回の確定対象</h3>
            <SaveStatus saving={scopeDraft !== null} failed={false} />
          </div>
          <ul className="space-y-2">
            {departments.map((d) => {
              const key = departmentKeyOf(d as unknown as AnyRecord);
              const inScope = shownScopeKeys.has(key);
              const hasStrategy = state.drafts.some((x) => x.kind === 'initial' && (x.generatedDepartmentKeys ?? []).includes(key));
              const open = state.projectSelections.some((p) => p.departmentKey === key && p.decision === 'pending');
              return (
                <li key={key}>
                  <label className="flex flex-wrap items-center gap-3 text-sm">
                    <input type="checkbox" className="h-4 w-4" checked={inScope} disabled={!canEdit || !loaded || isBusy} onChange={() => toggleScope(key)} />
                    <span className="font-semibold text-zinc-900">{d.name}</span>
                    {!inScope && <span className="text-xs text-zinc-500">対象外（作業中のデータは残ります）</span>}
                    {inScope && !hasStrategy && <span className="text-xs text-caution">戦略書が未作成です</span>}
                    {inScope && hasStrategy && open && <span className="text-xs text-zinc-500">プロジェクトの採否が残っています</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          {reasonLine(scopeBlocker)}
        </section>
      )}

      {tab === 'compare' && !confirmed && !finalReady && (
        <section className="space-y-6">
          <div className="space-y-2">
            <h3 className="text-lg font-semibold text-zinc-900">部門間調整</h3>
            {scopeCount >= 2 && <p className="text-sm text-zinc-700">{analysis ? '以下の調整案をご確認ください。' : '事業・部門間の連携や戦略の整合性を確認します。'}</p>}
            {scopeCount >= 2 && !latest && <p className="text-xs text-zinc-600">先に、部門のたたき台を作成してください。</p>}
            {staleAnalysis && (
              <div className="space-y-2 rounded-lg border border-caution bg-zinc-50 p-3">
                <p className="text-sm text-zinc-800">分析の後に、戦略書やプロジェクトの内容が変わりました。確定には、もう一度分析する必要があります。</p>
                <Button
                  onClick={() => latest && analyze()}
                  disabled={!!genBlocker || !latest || scopeCount < 2}
                  className="rounded-full h-9 px-4"
                >
                  最新の計画案をもう一度分析する
                </Button>
                {reasonLine(genBlocker)}
              </div>
            )}
            {reasonLine(operateBlocker)}
          </div>

          {!loaded && <p className="text-sm text-zinc-700">作業内容を読み込んでいます…</p>}

          {loaded && scopeCount < 2 && workGaps.length > 0 && (
            <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
              <p className="text-sm text-zinc-800">残りの作業を終えると、部門間調整が必要かを判定して確定できます。</p>
              <ul className="space-y-1 text-sm text-zinc-800">
                {workGaps.map((g) => (
                  <li key={g.departmentKey}>
                    <span className="font-semibold">{g.name}</span>：{g.reason === 'strategy' ? '戦略書の作成が残っています' : 'プロジェクトの採否が残っています'}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {loaded && !analysis && scopeCount >= 2 && (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <Button
                onClick={() => latest && analyze()}
                disabled={!!genBlocker || !latest || scopeCount < 2}
                className="h-11 rounded-full px-6"
              >
                AIで部門間調整案を作成
              </Button>
              {reasonLine(genBlocker)}
            </div>
          )}

          {analysis && analysis.candidates.length === 0 && (
            <p className="text-sm text-zinc-700">部門間の調整候補は見つかりませんでした。</p>
          )}

          {analysis && analysis.candidates.length > 0 && (
            <>

              {state.adjustmentProposals.length === 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg bg-zinc-50 p-3 text-sm text-zinc-800">
                  <span>まだAI調整案がありません。</span>
                  {canEdit && (
                    <>
                      <Button
                        onClick={() => generateProposalsFor(state)}
                        disabled={!!genBlocker || busy === 'proposal'}
                        className="rounded-full h-8 px-3 text-xs"
                      >
                        AI調整案を作る
                      </Button>
                      {reasonLine(genBlocker)}
                    </>
                  )}
                </div>
              )}

              <ol className="space-y-3">
                {analysis.candidates
                  .map((c, idx) => ({ c, idx }))
                  .filter(({ c }) => touchesScope(c.departments, scopeKeys) && !(hasAdditional && !!state.candidateDecisions[c.id]))
                  .map(({ c, idx }) => renderCandidate(c, idx))}
              </ol>
              {hasAdditional && decidedCandidateCount > 0 && (
                <details className="rounded-lg bg-zinc-50 px-3 py-2 text-sm">
                  <summary className="cursor-pointer font-semibold text-zinc-700">判断済み {decidedCandidateCount}件</summary>
                  <ol className="mt-3 space-y-3">
                    {analysis.candidates
                      .map((c, idx) => ({ c, idx }))
                      .filter(({ c }) => touchesScope(c.departments, scopeKeys) && !!state.candidateDecisions[c.id])
                      .map(({ c, idx }) => renderCandidate(c, idx))}
                  </ol>
                </details>
              )}
            </>
          )}

          {analysis && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <div className="flex flex-wrap items-center gap-3">
                  {analysis.candidates.some((c) => touchesScope(c.departments, scopeKeys) && !candidateChoice(c.id)) && (
                    <p className="text-sm text-zinc-700">未判断 {analysis.candidates.filter((c) => touchesScope(c.departments, scopeKeys) && !candidateChoice(c.id)).length}件</p>
                  )}
                  {analysis.candidates.some((c) => touchesScope(c.departments, scopeKeys) && !candidateChoice(c.id)) && canOperate && !decisionsUnsaved && (
                    <Button variant="outline" onClick={rejectUndecidedAdjustments} className="rounded-full h-8 px-3 text-xs">
                      未判断を一括で不採用にする
                    </Button>
                  )}
                </div>
              </div>

              {state.projectProposals.length > 0 && (
                <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
                  <div className="space-y-1">
                    <h4 className="font-semibold text-zinc-900">計画・KPIの変更候補</h4>
                    <p className="text-xs text-zinc-600">
                      関係部門の話し合いから出た提案です。採用した変更だけが、確定したときに正式な計画へ反映されます。
                    </p>
                  </div>
                  <ul className="space-y-3">
                    {state.projectProposals.map((p) => (
                      <li key={`${p.departmentKey}-${p.projectId}`} className="space-y-2 rounded-lg bg-zinc-50 p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="text-sm font-semibold text-zinc-900">
                            {p.departmentName}「{p.projectTitle}」
                          </p>
                          <Chip tone={p.decision === 'adopted' ? 'ok' : 'neutral'}>{PROJECT_PROPOSAL_LABEL[p.decision]}</Chip>
                        </div>
                        <p className="text-xs text-zinc-600">根拠：{showText(p.reason)}</p>
                        <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-800">
                          {projectChangeLines(p.base, p.proposed).map((line) => (
                            <li key={line}>{showText(line)}</li>
                          ))}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                          <ChoiceButton
                            selected={!(projectProposalKey(p) in pendingChoices) && p.decision === 'adopted'}
                            tone="adopt"
                            onClick={() => decideProjectProposal(p, 'adopted')}
                            disabled={!canOperate || projectProposalKey(p) in pendingChoices}
                          >
                            採用する
                          </ChoiceButton>
                          <ChoiceButton
                            selected={!(projectProposalKey(p) in pendingChoices) && p.decision === 'rejected'}
                            tone="reject"
                            onClick={() => decideProjectProposal(p, 'rejected')}
                            disabled={!canOperate || projectProposalKey(p) in pendingChoices}
                          >
                            採用しない
                          </ChoiceButton>
                          <SaveStatus
                            saving={projectProposalKey(p) in pendingChoices}
                            failed={failedDecisionKeys[projectProposalKey(p)] === true}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {state.verification && verificationFresh && state.verification.candidates.length > 0 && (
                <section id="stage3-verification-results" className="scroll-mt-28 space-y-3">
                  <h4 className="font-semibold text-zinc-900">追加の調整案</h4>
                  <ol className="space-y-3">
                    {state.verification.candidates.filter((c) => !isVerificationDecided(c)).map((c, idx) => renderVerificationItem(c, idx))}
                  </ol>
                  {decidedVerificationCount > 0 && (
                    <details className="rounded-lg bg-zinc-50 px-3 py-2 text-sm">
                      <summary className="cursor-pointer font-semibold text-zinc-700">判断済み {decidedVerificationCount}件</summary>
                      <ol className="mt-3 space-y-3">
                        {state.verification.candidates.filter((c) => isVerificationDecided(c)).map((c, idx) => renderVerificationItem(c, idx))}
                      </ol>
                    </details>
                  )}
                  {undecidedVerificationCount > 0 && canOperate && !decisionsUnsaved && (
                    <div className="flex flex-wrap items-center gap-3 border-t pt-3">
                      <p className="text-xs text-zinc-700">未判断 {undecidedVerificationCount}件</p>
                      <Button variant="outline" onClick={rejectUndecidedVerificationResults} className="rounded-full h-8 px-3 text-xs">
                        未判断を一括で不採用にする
                      </Button>
                    </div>
                  )}
                </section>
              )}
              {decisionsComplete && (
                <div className="flex flex-col items-end gap-1 border-t pt-4">
                  <Button onClick={applyAdjustments} disabled={!canOperate || !!genBlocker} className="rounded-full h-10 px-5">
                    最終確認へ進む
                  </Button>
                  {reasonLine(genBlocker)}
                </div>
              )}
            </>
          )}

          <details className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm">
            <summary className="cursor-pointer font-semibold text-zinc-700">計画案の比較</summary>
            <div className="mt-3 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {analysis && (
                  <Button
                    variant="outline"
                    onClick={() => latest && analyze()}
                    disabled={!!genBlocker || !latest || scopeCount < 2}
                    className="rounded-full h-9 px-4"
                  >
                    最新の計画案をもう一度分析する
                  </Button>
                )}
                {analysis && analysis.candidates.length > 0 && canEdit && state.adjustmentProposals.length > 0 && (
                  <Button variant="outline" onClick={() => generateProposalsFor(state)} disabled={!!genBlocker || busy === 'proposal'} className="rounded-full h-9 px-4">
                    AI調整案をもう一度作る
                  </Button>
                )}
              </div>
              <div className="space-y-2">
                <h4 className="font-semibold text-zinc-800">最新の計画案の比較</h4>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-gray-600">
                      <th className="py-2">部門</th>
                      <th className="py-2">最新案の計画（既存・新規）</th>
                      <th className="py-2">変更案（未判断・採用）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {departments.map((d) => {
                      const key = departmentKeyOf(d as unknown as AnyRecord);
                      const draftDept = latest?.departments.find((x) => departmentKeyOf(x as unknown as AnyRecord) === key);
                      const titles = draftDept?.projects.map((p) => p.title) ?? (d.projects ?? []).map((p) => String((p as AnyRecord).title ?? ''));
                      const pending = state.selections.filter((s) => s.departmentKey === key && s.decision === 'pending').length;
                      const applied = state.selections.filter((s) => s.departmentKey === key && s.decision === 'applied').length;
                      return (
                        <tr key={key} className="border-b align-top">
                          <td className="py-2 font-semibold">{d.name}</td>
                          <td className="py-2 text-xs">{titles.length > 0 ? titles.join(' / ') : '（計画なし）'}</td>
                          <td className="py-2 text-xs">
                            未判断 {pending}・採用 {applied}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </details>

        </section>
      )}

      {tab === 'compare' && !confirmed && finalReady && (
        <section id="stage3-final-confirm" className="scroll-mt-28 space-y-4">
          <div className="space-y-2">
            <h3 className="text-lg font-semibold text-zinc-900">戦略書を確定できます</h3>
            <p className="text-sm text-zinc-700">
              {scopeDepartments.length === 1 ? '今回は1事業の戦略を確定します。' : '必要な確認が完了しました。事業・部門戦略を正式に確定します。'}
            </p>
            <p className="text-sm text-zinc-900">対象：{scopeDepartments.map((d) => d.name).join('・')}</p>
            {outOfScopeDepartments.length > 0 && (
              <p className="text-xs text-zinc-600">
                対象外：{outOfScopeDepartments.map((d) => d.name).join('・')}（作業中のデータは残ります）
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={confirm} disabled={!canOperate || confirmBlocker !== null} className="rounded-full h-10 px-5">
              戦略書を確定する
            </Button>
            {reasonLine(confirmBlocker)}
          </div>
          {outOfScopeDepartments.length > 0 && (
            <button
              type="button"
              onClick={() => setTab(`dept:${departments.indexOf(outOfScopeDepartments[0])}` as Tab)}
              className="self-start text-sm text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
            >
              他の事業の戦略書も作成する
            </button>
          )}
          {confirmResultNote}
          <details className="text-sm">
            <summary className="cursor-pointer text-zinc-600 underline underline-offset-2">確定内容を見る</summary>
            <div className="mt-3">
              {loaded ? (
                renderConfirmSummary()
              ) : (
                <p className="text-xs text-gray-700">作業内容を読み込んでいます。確定する内容は読み込み後に表示されます。</p>
              )}
            </div>
          </details>
        </section>
      )}
    </article>
    </>
  );
}
