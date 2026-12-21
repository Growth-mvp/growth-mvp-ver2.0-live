// /components/CEOChatPanel.tsx
'use client';
import { stableIdText } from '@/lib/cascade/stage3StrategyBook';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';

import React, { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react';
import { on } from '@/utils/actionBus';
import { useUserStore } from '@/store/userStore';
import { useStrategyStore, type StrategyState } from '@/store/strategyStore';
import {
  ceoChatOwnerKey,
  clearCeoChat,
  CEO_CHAT_END_EVENT,
  getCeoChatMessages,
  isCeoChatRequestCurrent,
  openCeoChatRequest,
  setCeoChatPending,
  updateCeoChatMessages,
  useCeoChatStore,
} from '@/store/ceoChatStore';
import AbstractCoachAvatar from '@/components/AbstractCoachAvatar';
import { useAiProcessingStore } from '@/store/aiProcessingStore';
import { aiFetch } from '@/utils/aiFetch';
import CEOChatMarkdown from '@/components/CEOChatMarkdown';
import CEOChatReviewTargets from '@/components/CEOChatReviewTargets';
import CEOChatStage5Reflect from '@/components/CEOChatStage5Reflect';
import CEOChatStage2Reflect from '@/components/CEOChatStage2Reflect';
import { parseReviewTargets } from '@/lib/ceoChat/reviewTargets';
import { supabase } from '@/utils/supabase/client';
import { usePathname, useRouter } from 'next/navigation';
import { screenIdForPathname } from '@/lib/screens/screenContext';
import CEOChatCompanionCard from '@/components/CEOChatCompanionCard';
import CEOChatVoiceControls, { type InputMode } from '@/components/CEOChatVoiceControls';
import { resolveVoiceNavigation, type VoiceDepartment } from '@/lib/voice/navigationIntent';
import { contextDepartments, issueProposalOf, resolveOperationInstruction, type OperationProposal } from '@/lib/aiOperations/instruction';
import { parseOperationCandidate } from '@/lib/aiOperations/consultOperation';
import {
  closeOtherOpenIssues,
  decideProposalReply,
  declinedProposalKeysOf,
  isProposalConsent,
  isProposalRegistration,
  newTopicSince,
  openIssueProposalsOf,
  openProposalMessageOf,
  registrationTargetOf,
  type ChatProposal,
} from '@/lib/aiOperations/proposal';
import { newChatProposal, proposalSignatureOf } from '@/lib/aiOperations/proposalState';
import { applyDirectProposal, applyStageOp, isDirectProposal, planRemoval, planUndo } from '@/lib/aiOperations/applyDirect';
import { useAiUndoStore } from '@/lib/aiOperations/aiUndoStore';
import { resolveStage1Input } from '@/lib/aiOperations/stage1Input';
import { parseStage2Candidate, resolveStage2Input, stage2RequestArea } from '@/lib/stage2/stage2Input';
import { isSavedStage2Op, type SavedStage2Op } from '@/lib/stage2/stage2InputChange';
import { prepareStage2InputProposal } from '@/lib/stage2/stage2InputClient';
import { applyStage2Op } from '@/lib/stage2/stage2Apply';
import { applyUndoRecord } from '@/lib/aiOperations/undoDispatch';
import { useStage2CommandStore } from '@/lib/stage2/stage2Command';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { effectiveIssueRows, externalAnalysisFingerprintOf, issueAnalysisFingerprintOf, isExternalAnalysisCurrent } from '@/lib/stage2/issueAnalysis';
import { getStage1DataWithFallback } from '@/utils/stageSnapshot';
import { useAiHighlightStore } from '@/store/aiHighlightStore';
import { OPERATION_ROLE_DENIED, proposalRequiredRole, roleMeetsRequirement } from '@/lib/aiOperations/guard';
import { useStage3CommandStore } from '@/lib/aiOperations/stage3Command';
import { parseStage4Intent } from '@/lib/aiOperations/stage4';
import { parseStage5KrIntent } from '@/lib/aiOperations/stage5Kr';
import { parseStage5FinanceActualIntent, requestStage5FinanceActual } from '@/lib/aiOperations/stage5FinanceActual';
import { stage6InputSource } from '@/lib/aiOperations/stage6Command';
import { parseStage6Input, stage6DisplayValue, stage6RawValue } from '@/lib/aiOperations/stage6Input';
import { monthLabelOf, requestStage5Kr } from '@/lib/aiOperations/stage5Client';
import { parseStage5ProgressCommentIntent, requestStage5ProgressComment } from '@/lib/aiOperations/stage5ProgressComment';
import { requestStage4, stage4ExcludedTitles, stage4PlanHref, stage4ProjectRefs } from '@/lib/aiOperations/stage4Client';
import { conversationProjectIdOf } from '@/lib/aiOperations/projectTarget';
import { useOperationProposalStore } from '@/lib/aiOperations/proposalStore';
import { parseScenarioComparison, compareStage6Scenarios } from '@/lib/aiOperations/stage6Compare';
import { parseLogEdit, type LogEditCommand } from '@/lib/aiOperations/stage5LogEdit';
import CEOChatLogEditCard from '@/components/CEOChatLogEditCard';
import CEOChatProposalCard from '@/components/CEOChatProposalCard';
import {
  isVoiceDisabledFor,
  readAutoRead,
  readReplyMode,
  writeAutoRead,
  writeReplyMode,
  type ReplyMode,
} from '@/lib/voice/voiceSettings';
import { speakChunks, stopSpeaking } from '@/lib/voice/browserSpeech';
import { toSpeakableChunks } from '@/lib/voice/speechText';
import { useVoiceConversation } from '@/hooks/useVoiceConversation';
import { useGptLiveConversation } from '@/hooks/useGptLiveConversation';
import { gptLiveAllowedFor } from '@/lib/voice/gptLiveAvailability';
import { isAttachmentRequest, isAutofillRequest, publicProfileQuery } from '@/lib/autofill/intent';
import { describeDocumentCandidate } from '@/lib/autofill/documentSummary';
import { useAutofillStore } from '@/lib/autofill/autofillStore';
import { runAutofillPipeline } from '@/lib/autofill/client';
import { runDocumentFinance, runPublicProfile } from '@/lib/autofill/publicClient';
import { judgeCompanion, type CompanionAction } from '@/lib/companion/companionEngine';
import { buildCompanionSnapshot } from '@/lib/companion/companionSnapshot';
import { COMPANION_PROGRESS_CHANGED_EVENT, requestProgressFacts } from '@/lib/companion/companionProgressClient';
import type { ProgressFacts } from '@/lib/companion/companionProgressFacts';
import { pickCompanionCard } from '@/lib/companion/companionCardPriority';
import {
  outreachCardOf,
  outreachKeyOf,
  readOutreachShown,
  recordOutreachShown,
} from '@/lib/companion/personalOutreach';
import { fetchPersonalProfile } from '@/lib/personalProfile/client';
import { POSITION_LABELS } from '@/lib/personalProfile/profile';
import {
  factsFingerprint,
  mayShow as mayShowProactive,
  readPacing,
  recordDismissed,
  recordShown as recordProactiveShown,
  type Candidate as ProactiveCandidate,
} from '@/lib/companion/companionPacing';
import { detectMilestone, fingerprint, MILESTONE_LABEL } from '@/lib/companion/companionMilestones';
import { requestMilestoneAdvice } from '@/lib/companion/companionAdviceClient';
import {
  decodeRiskStored,
  encodeRiskStored,
  requestRiskReview,
  riskReviewView,
  type StoredRisk,
} from '@/lib/companion/companionRiskClient';
import { STATUS_TITLE } from '@/lib/companion/companionRisk';
import { jstDayKey } from '@/lib/companion/jst';
import {
  isCompanionKilled,
  readCompanionPref,
  canLeadCompanyConsulting,
  canUsePersonalCompanion,
  writeCompanionPref,
  canRequestAdvice,
  recordAdviceRequested,
  readAdviceText,
  writeAdviceText,
  type CompanionStores,
} from '@/lib/companion/companionPolicy';
import { saveStatusTypeOf } from '@/lib/strategy/saveStatus';
import { consultPayloadFor } from '@/lib/consult/consultFocus';
import { useConsultFocusStore } from '@/store/consultFocusStore';
import { projectMeetingCommand } from '@/lib/stage5/projectMeetings';
import { isSameDraftTarget } from '@/lib/stage5/consultDraft';
import { consultKeyOf, useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';
import {
  AskFailureError,
  classifyAskError,
  describeAskFailure,
  evaluateAskCompanyGate,
  rateLimitReasonOf,
} from '@/lib/ceoChat/askPolicy';
import {
  askHistoryOfThread,
  CEO_CHAT_GREETING,
  type CeoChatMessage,
} from '@/lib/ceoChat/chatHistory';

type Msg = CeoChatMessage;

const greetingBubble = (m: Msg) => m.role === 'assistant' && m.content === CEO_CHAT_GREETING[0].content;

const RISK_CHECK_DEBOUNCE_MS = 3000;

function withoutLastUserMessage(messages: Msg[]): Msg[] {
  const index = messages.map((m) => m.role).lastIndexOf('user');
  return index < 0 ? messages : messages.filter((_, i) => i !== index);
}

type AskResp = {
  content?: string;
  discussedTarget?: unknown;
  reply?: { content?: string };
  stageUsed?: 'strategy' | 'manual' | 'generic' | 'hybrid';
  confidence?: number;
  error?: string;
  reviewTargets?: unknown;
  operationCandidate?: unknown;
  stage2Operation?: unknown;
  operationProposal?: { op?: unknown };
};

type Props = { embedded?: boolean };

const ASK_TIMEOUT_MS = 90_000;         // 応答待ちの上限（Web検索を含む処理時間を見込む）

/** 公開資料からの入力の依頼：候補を作り、STAGE1の承認欄へ渡す（反映はしない。AIは呼ばない）。進行状況を同じ発言に示す */
async function requestAutofillFromChat(args: {
  ticket: Parameters<typeof updateCeoChatMessages>[0];
  text: string;
  companyId: string;
  strategyId: string;
  signal: AbortSignal;
  isStale: () => boolean;
}): Promise<void> {
  const setLast = (content: string) => {
    if (args.isStale()) return;
    updateCeoChatMessages(args.ticket, (msgs) => [...msgs.slice(0, -1), { role: 'assistant', content }]);
  };
  updateCeoChatMessages(args.ticket, (msgs) => [...msgs, { role: 'assistant', content: '公開資料から取得しています…' }]);
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return setLast('ログインが必要です。');
    const result = await runAutofillPipeline({
      text: args.text,
      companyId: args.companyId,
      strategyId: args.strategyId,
      token,
      signal: args.signal,
      onProgress: (p) => setLast(`取得中：${p.label}（${p.step}/${p.total}）`),
    });
    if (args.isStale()) return;
    if (result.status === 'FOUND') {
      const c = result.candidate;
      useAutofillStore.getState().setPending({ companyId: args.companyId, strategyId: args.strategyId, fetchedAt: result.fetchedAt, candidate: c });
      const notes = [
        result.missingPeriods.length > 0 ? `取得できなかった決算期：${result.missingPeriods.join('、')}` : '',
        '取得できなかった項目・確認できなかった項目は未入力のままです（推測で補っていません）。',
      ].filter(Boolean);
      return setLast(
        [
          `「${c.filer.name}」（証券コード ${c.filer.secCode ?? '未確認'}）の有価証券報告書から候補を作りました。`,
          `対象：直近${c.finance.length}期の財務、企業情報${c.segments ? '、事業セグメント' : ''}（最新の書類 ${c.docId}）`,
          'STAGE1の「①企業情報・事業内容」にある候補欄で、取得対象の企業名と内容を確認し、承認すると反映して保存されます。承認するまで入力欄は変わりません。',
          ...notes,
        ].join('\n'),
      );
    }
    if (result.status === 'AMBIGUOUS') {
      const names = result.candidates.map((c) => `${c.name}（証券コード ${c.secCode ?? '未確認'}）`).join('\n');
      return setLast(`同じ名前の会社が複数あります。証券コード（4桁）を付けて、もう一度依頼してください。\n${names}`);
    }
    return setLast(result.message);
  } catch {
    setLast('公開資料からの取得に失敗しました。時間をおいて再度お試しください。');
  }
}

const PUBLIC_PROFILE_MESSAGE: Record<string, string> = {
  NOT_FOUND: '公開情報から該当する会社を見つけられませんでした。正式な会社名で依頼し直してください。',
  SEARCH_TIMEOUT: '公開情報の検索が時間内に終わりませんでした。時間をおいて再度依頼してください。',
  SEARCH_FAILED: '公開情報の検索に失敗しました。時間をおいて再度依頼してください。',
  QUERY_UNCLEAR: '会社名を含めて依頼してください。',
};

/** 非上場企業の公開情報（会社名で検索）から候補を作り、STAGE1の承認欄へ渡す（反映はしない。AIの会話は使わない） */
async function requestPublicProfileFromChat(args: {
  ticket: Parameters<typeof updateCeoChatMessages>[0];
  name: string;
  companyId: string;
  strategyId: string;
  signal: AbortSignal;
  isStale: () => boolean;
}): Promise<void> {
  const setLast = (content: string) => {
    if (args.isStale()) return;
    updateCeoChatMessages(args.ticket, (msgs) => [...msgs.slice(0, -1), { role: 'assistant', content }]);
  };
  updateCeoChatMessages(args.ticket, (msgs) => [...msgs, { role: 'assistant', content: `「${args.name}」のWebから会社情報を取得しています…` }]);
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return setLast('ログインが必要です。');
    const result = await runPublicProfile({ name: args.name, companyId: args.companyId, strategyId: args.strategyId, token, signal: args.signal });
    if (args.isStale()) return;
    if (result.status === 'FOUND') {
      useAutofillStore.getState().setPending({ companyId: args.companyId, strategyId: args.strategyId, fetchedAt: result.fetchedAt, candidate: result.candidate });
      return setLast(
        [
          `「${result.candidate.filer.name}」の公開情報から候補を作りました（出典と確認日を付けています）。`,
          'STAGE1の「①企業情報・事業内容」にある候補欄で内容と出典を確認し、承認すると反映して保存されます。承認するまで入力欄は変わりません。',
          '取得できなかった項目は未入力のままです（推測で補っていません）。',
          '出典の原文はまだ確認していません（出典未照合）。承認画面で出典のURLを開いて内容を確認してから承認してください。',
        ].join('\n'),
      );
    }
    return setLast(result.message ?? PUBLIC_PROFILE_MESSAGE[result.status] ?? '公開情報から候補を作れませんでした。');
  } catch {
    setLast('公開情報からの取得に失敗しました。時間をおいて再度お試しください。');
  }
}

/** 添付された資料（PDF・Excel・CSV）から財務の候補を作り、STAGE1の承認欄へ渡す（反映はしない） */
async function requestDocumentFromChat(args: {
  ticket: Parameters<typeof updateCeoChatMessages>[0];
  files: File[];
  companyId: string;
  strategyId: string;
  signal: AbortSignal;
  isStale: () => boolean;
}): Promise<void> {
  const setLast = (content: string) => {
    if (args.isStale()) return;
    updateCeoChatMessages(args.ticket, (msgs) => [...msgs.slice(0, -1), { role: 'assistant', content }]);
  };
  updateCeoChatMessages(args.ticket, (msgs) => [...msgs, { role: 'assistant', content: '資料を読み込んでいます…' }]);
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return setLast('ログインが必要です。');
    const result = await runDocumentFinance({ files: args.files, token, signal: args.signal });
    if (args.isStale()) return;
    if (result.status === 'FOUND') {
      useAutofillStore.getState().setPending({
        companyId: args.companyId,
        strategyId: args.strategyId,
        fetchedAt: new Date().toISOString(),
        candidate: result.candidate,
      });
      const years = result.candidate.finance.map((y) => `${y.year}年度`).join('・');
      const summary = describeDocumentCandidate(result.candidate);
      const lead = years
        ? [
            `資料から財務の候補を作りました（${years}）。`,
            'STAGE1の「①企業情報・事業内容」にある候補欄で、資料が登録中の企業のものか確認し、承認すると反映して保存されます。承認するまで入力欄は変わりません。',
          ]
        : [
            '資料から財務の候補は作れませんでした。取得できた項目だけを、STAGE1の候補欄に出しています。',
            'STAGE1の「①企業情報・事業内容」にある候補欄で確認できます。承認するまで入力欄は変わりません。',
          ];
      return setLast(
        [
          ...lead,
          summary.obtained.length > 0 ? `取得できた項目：${summary.obtained.join('、')}` : '',
          summary.missing.length > 0 ? `取得できなかった項目：${summary.missing.join('、')}` : '',
          ...result.candidate.issues,
        ]
          .filter(Boolean)
          .join('\n'),
      );
    }
    return setLast(result.message);
  } catch (e) {
    const code = e instanceof Error ? e.message : '';
    setLast(
      code === 'insufficient_role' || code === 'forbidden'
        ? '資料の読み込みは管理者または管理職のみ実行できます。'
        : code === 'parse_failed'
          ? '資料の解析中にエラーが起きたため、取り込めませんでした。取り込める内容がないという意味ではありません。時間をおいて再度お試しください。'
          : '資料の読み込みに失敗しました。時間をおいて再度お試しください。',
    );
  }
}

type RevenueRow = { year: number; revenue?: number | null };

function revenueYenByYear(rows: RevenueRow[] | undefined): Record<number, number | null> {
  const out: Record<number, number | null> = {};
  for (const r of rows ?? []) out[r.year] = typeof r.revenue === 'number' ? r.revenue : null;
  return out;
}

const PROPOSAL_DISCARD_MESSAGE: Record<'expired' | 'scope' | 'changed', string> = {
  expired: '提案の有効期限が切れたため、反映しませんでした。もう一度ご相談ください。',
  scope: '企業・戦略が切り替わったため、提案を反映しませんでした。',
  changed: '提案の後に対象の内容が変わったため、反映しませんでした。もう一度ご相談ください。',
};

/** 画面（STAGE2）の文脈。相談の操作候補の検証と、STAGE2の依頼の読み取りに使う */
export function stage2ContextOf(st: ReturnType<typeof useStrategyStore.getState>, focusQuestionId: string | null) {
  const issueAnalysis = st.swotSuggestions?.issueAnalysis;
  const issueEdits = st.swotSuggestions?.issueEdits ?? {};
  const issueBlocks = getStage1DataWithFallback({ stage1Issues: st.stage1Issues, valueAnalysis: st.valueAnalysis }, st.companyId).issueBlocks;
  const externalScope = {
    companyId: st.companyId,
    companyName: st.companyName,
    industry: st.industry,
    location: st.location,
    customerSegment: st.customerSegment,
    businessContent: st.businessContent,
    businessSegments: st.businessSegments,
    businessPortfolio: st.businessPortfolio,
  };
  const externalAnalysisCurrent = isExternalAnalysisCurrent(externalScope, st.swotSuggestions?.analysisScopeFingerprint);
  const issueFingerprint = issueAnalysisFingerprintOf({
    strategyDataId: st.strategyId,
    companyId: st.companyId,
    externalScopeFingerprint: externalAnalysisFingerprintOf(externalScope),
    ceoIntent: st.ceoIntent ?? '',
    mvv: { thought: st.thought ?? '', mission: st.mission ?? '', vision: st.vision ?? '', value: st.value ?? '' },
    targets: st.companyTargets ?? [],
    finance: st.financePL ?? [],
    issueBlocks,
    business: { industry: st.industry ?? '', businessContent: st.businessContent ?? '', businessSegments: st.businessSegments ?? [] },
    portfolio: st.businessPortfolio,
    swot: { strength: st.strength ?? '', weakness: st.weakness ?? '', opportunity: st.opportunity ?? '', threat: st.threat ?? '' },
    otAnalysis: {
      generatedAt: st.swotSuggestions?.generatedAt,
      opportunity: st.swotSuggestions?.opportunity,
      threat: st.swotSuggestions?.threat,
      insights: st.swotSuggestions?.insights,
      sources: st.swotSuggestions?.sources,
      evidence: st.swotSuggestions?.evidence,
      candidatePool: st.swotSuggestions?.candidatePool,
      selection: st.swotSuggestions?.selection,
      analysisScopeFingerprint: st.swotSuggestions?.analysisScopeFingerprint,
    },
  });
  const issueAnalysisStale = Boolean(issueAnalysis && (issueAnalysis.inputFingerprint !== issueFingerprint || !externalAnalysisCurrent));
  const latestIssues = effectiveIssueRows(
    (issueAnalysis?.issues ?? []).map((issue: any, index: number) => ({ ...issue, id: issue.id ?? `issue-${index + 1}` })),
    issueEdits,
    st.swotSuggestions?.issueEditBases ?? {}
  );
  return {
    targets: (st.companyTargets ?? []) as Array<{ id: string; label: string; unit: string; base: number; dueYear?: number }>,
    swot: {
      strength: (st.strength ?? '').slice(0, 8000),
      weakness: (st.weakness ?? '').slice(0, 8000),
      opportunity: (st.opportunity ?? '').slice(0, 8000),
      threat: (st.threat ?? '').slice(0, 8000),
    },
    managementIssues: latestIssues.slice(0, 10).map((issue: any) => ({
      id: issue.id, priority: issue.priority, title: String(issue.title ?? '').slice(0, 300), content: String(issue.content ?? '').slice(0, 1500),
      importance: String(issue.importance ?? '').slice(0, 800), evidence: String(issue.evidence ?? '').slice(0, 1000),
      impact: String(issue.impact ?? '').slice(0, 800), crossSwot: String(issue.crossSwot ?? '').slice(0, 800), unknowns: String(issue.unknowns ?? '').slice(0, 500),
    })),
    issueAnalysisStale,
    externalAnalysisStale: !externalAnalysisCurrent,
    issueAnalysisStatus: !issueAnalysis ? '未分析' : issueAnalysisStale ? '古い分析結果。最新入力として扱わないこと' : '現在の入力に基づく分析結果',
    issueAnalysisSources: externalAnalysisCurrent ? (st.swotSuggestions?.sources ?? []).slice(0, 8).map((source: any) => ({ title: source.title, url: source.url })) : [],
    answers: Object.fromEntries((st.answers12 ?? []).map((a) => [a.id, (a.answer ?? '').slice(0, 8000)])),
    focusQuestionId,
    questionIds: STAGE2_QUESTIONS_12.map((q) => q.id),
  };
}

function proposalIntroText(p: OperationProposal): string {
  if (p.kind === 'stage2.input') return 'STAGE2の入力案を確認してください。承認すると保存します。';
  if (p.kind === 'stage1.issue') {
    return `経営課題「${p.title}」の入力案を作りました（まだ保存していません）。内容を確かめ、「承認して保存」を押すと追加して保存されます。`;
  }
  if (p.kind === 'stage5.kr') {
    return `「${p.projectTitle}」の${p.krLabel}の${monthLabelOf(p.asOf)}の実績（${p.value}${p.unit}）の入力案を作りました（まだ保存していません）。内容を確かめ、「承認して保存」を押すと保存されます。`;
  }
  if (p.kind === 'stage5.financeActual') {
    return `「${p.projectTitle}」の${p.itemLabel}、${monthLabelOf(p.ym)}の財務実績を${p.amountYen.toLocaleString('ja-JP')}円にする案を作りました（まだ保存していません）。変更前後を確認し、「承認して保存」を押してください。`;
  }
  if (p.kind === 'stage5.progressComment') {
    return `「${p.projectTitle}」の実施事項「${p.actionTitle}」の進捗メモを変更する案を作りました（まだ保存していません）。変更前後を確認し、「承認して保存」を押してください。`;
  }
  if (p.kind === 'stage6.input') {
    return `STAGE6の${p.label}を${stage6DisplayValue(p.field, p.value)}にする入力案を作りました。承認すると画面の試算条件に反映します。財務計画として保存するには、試算結果を確認してSTAGE6の「財務計画を保存」を押してください。`;
  }
  if (p.kind === 'stage4.adopt') {
    return `「${p.projectTitle}」の実行計画を採用する入力案を作りました（まだ採用していません）。内容を確かめ、「承認して保存」を押すと採用されます。`;
  }
  if (p.kind === 'stage4.plan') {
    return `「${p.projectTitle}」の実行計画書への変更の入力案を作りました（まだ保存していません）。内容を確かめ、「承認して保存」を押すと保存されます。`;
  }
  if (p.kind === 'stage3.question') {
    return `${p.departmentName}の6つの問い${p.stepNumber}番目の入力案を作りました（まだ保存していません）。内容を確かめ、「承認して保存」を押すと保存されます。`;
  }
  if (p.kind === 'stage3.mission') {
    return `${p.departmentName}のミッション変更案を作りました（まだ保存していません）。承認するとSTAGE3の作業版に保存されます。正式な戦略への反映は、確定時に行われます。`;
  }
  if (p.kind === 'stage3.workField') {
    return `${p.departmentName}の「${p.itemLabel}」変更案を作りました（まだ保存していません）。承認するとSTAGE3の作業版に保存されます。正式な戦略への反映は、確定時に行われます。`;
  }
  if (p.kind === 'stage3.keyIssueAdd') {
    return `${p.departmentName}の重点課題を1件追加する案を作りました（まだ保存していません）。既存の項目を確認し、承認するとSTAGE3の作業版に保存されます。正式な戦略への反映は、確定時に行われます。`;
  }
  if (p.kind === 'stage3.projectField') {
    return `「${p.projectTitle}」の${p.fieldLabel}変更案を作りました（まだ保存していません）。承認するとSTAGE3の作業版に保存され、正式データは戦略書を確定するまで変わりません。`;
  }
  if (p.kind === 'stage2.ceoIntent') {
    return '「経営者の思い」への入力案を作りました（まだ保存していません）。内容を確かめ、「承認して保存」を押すと保存されます。';
  }
  if (p.kind === 'stage2.remove' || p.kind === 'stage2.commit') {
    return `${p.impact} 内容を確かめ、承認すると実行されます（まだ実行していません）。`;
  }
  if (p.kind === 'stage1.remove') {
    return `${p.impact} 内容を確かめ、「削除を承認」を押すと削除されます（まだ削除していません）。`;
  }
  if (p.kind === 'stage1.op') {
    const field = p.op.kind === 'finance' ? `${p.op.year}年度の${p.op.label}` : `STAGE1の${p.op.display}`;
    return `${field}の変更案を作りました（まだ反映していません）。内容を確かめ、「既存の値を置き換えて反映」を押すと入力欄に反映されます。`;
  }
  return `${p.year}年度の全社売上高の入力案を作りました（まだ保存していません）。「承認して保存」を押すと、STAGE1の財務に反映して保存されます。`;
}

const STARTER_QUESTIONS = [
  '今、何から取り組めばいい？',
  '当社の経営戦略について相談したい',
  'この画面の使い方を教えて',
];

const COMPACT_HEADER_CONTENT_WIDTH = 300;
const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default function CEOChatPanel({ embedded = true }: Props) {
  const { user } = useUserStore();
  const [pendingLogEdit, setPendingLogEdit] = useState<{ command: LogEditCommand; companyId: string; strategyId: string } | null>(null);
  // 生成・確定の結果を、チャットに正確に伝える（画面の処理が結果を報告したとき）
  const stage2Report = useStage2CommandStore((s) => s.lastReport);
  const stage2ReportSince = useRef(Date.now());
  useEffect(() => {
    if (!stage2Report || stage2Report.at < stage2ReportSince.current) return;
    const ticket = openCeoChatRequest(useCeoChatStore.getState().ownerKey);
    updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: stage2Report.message }]);
  }, [stage2Report]);
  // 会社切替の検知用。会話履歴と進行中の応答はこの会社に紐づける
  const companyId = useUserStore((s) => s.companyId);
  const pathname = usePathname();
  const router = useRouter();
  const ownerKey = ceoChatOwnerKey(user?.id, companyId);
  const voiceOff = isVoiceDisabledFor(
    companyId,
    process.env.NEXT_PUBLIC_CEO_VOICE_DISABLED,
    process.env.NEXT_PUBLIC_CEO_VOICE_DISABLED_COMPANY_IDS,
  );

  const headerRef = useRef<HTMLElement>(null);
  const [headerContentWidth, setHeaderContentWidth] = useState(0);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || !('ResizeObserver' in window)) return;
    const ro = new ResizeObserver(([entry]) => setHeaderContentWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const headerAvatarSize = headerContentWidth > 0 && headerContentWidth < COMPACT_HEADER_CONTENT_WIDTH ? 64 : 80;

  // === Strategy Store ===
  const strategyId = useStrategyStore((s: StrategyState) => s.strategyId);
  const setStrategyIdRef = useRef(useStrategyStore.getState().setStrategyId);
  useEffect(() => {
    setStrategyIdRef.current = useStrategyStore.getState().setStrategyId;
  }, []);

  // ★ Option 2: refetchFromServer 完了を待つための既存フラグ
  const restoreReady = useStrategyStore((s: StrategyState) => s.restoreReady);
  const isHydrated = useStrategyStore((s: StrategyState) => s.boot?.isHydrated);
  const isFetchingFromServer = useStrategyStore(
    (s: StrategyState) => s.__isFetchingFromServer
  );
  const shouldWaitForRestore =
    !isHydrated || !restoreReady || isFetchingFromServer;

  // Hydration（Zustand persist）
  const [storeHydrated, setStoreHydrated] = useState(
    (useStrategyStore as any)?.persist?.hasHydrated?.() ?? false
  );
  useEffect(() => {
    const api: any = (useStrategyStore as any)?.persist;
    if (!api?.onFinishHydration) {
      const t = setTimeout(() => setStoreHydrated(true), 0);
      return () => clearTimeout(t);
    }
    const unsub = api.onFinishHydration(() => setStoreHydrated(true));
    if (api.hasHydrated()) setStoreHydrated(true);
    return () => unsub?.();
  }, []);

  // strategyId の変更ログ（開発時のみ）
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    let prev = useStrategyStore.getState().strategyId;
    const unsub = useStrategyStore.subscribe((state) => {
      const id = state.strategyId;
      if (id !== prev) {
        // console.log('[panel] strategyId changed =>', id);
        prev = id;
      }
    });
    return () => unsub();
  }, []);

  // 会話履歴はストアが保持する（パネルの開閉・aside/ドロワーの切替でも失われない）
  const messages = useCeoChatStore((s) => (s.ownerKey === ownerKey ? s.messages : CEO_CHAT_GREETING));
  const sending = useCeoChatStore((s) => s.pending && s.ownerKey === ownerKey);

  const [input, setInput] = useState('');
  const selection = useSelectedProjectStore((st) => st.selection);
  const consult = useSelectedProjectStore((st) => st.consult);
  useEffect(() => {
    if (consult) setInput(consult.text);
  }, [consult]);
  const [notice, setNotice] = useState<string | null>(null);
  const [ctxUpdated, setCtxUpdated] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [booting, setBooting] = useState(false);
  const [mounted, setMounted] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const debounceRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bootingLockRef = useRef(false);
  const unmountedRef = useRef(false);
  const autoEnsureOnceRef = useRef(false);
  const askAbortRef = useRef<AbortController | null>(null);

  // 音声：読み上げは初期状態でOFF。開いた時点の履歴は読み上げず、新しく届いた回答だけを読む
  const [autoRead, setAutoRead] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [inputMode, setInputMode] = useState<InputMode>('text');
  const spokenRef = useRef<{ owner: string | null; msg: Msg | null }>({ owner: null, msg: null });

  useEffect(() => {
    if (!user?.id) return;
    setAutoRead(readAutoRead(window.localStorage, user.id));
  }, [user?.id]);

  useEffect(() => {
    const last = messages[messages.length - 1] ?? null;
    const prev = spokenRef.current;
    spokenRef.current = { owner: ownerKey, msg: last };
    if (prev.owner !== ownerKey || prev.msg === last) return;
    if (!autoRead || voiceOff || conversationActiveRef.current || !last || last.role !== 'assistant' || !last.answered) return;
    speakChunks(toSpeakableChunks(last.content), {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
    });
  }, [messages, ownerKey, autoRead, voiceOff]);

  useEffect(() => () => stopSpeaking(), []);

  const changeAutoRead = (on: boolean) => {
    setAutoRead(on);
    if (user?.id) writeAutoRead(window.localStorage, user.id, on);
    if (!on) stopSpeaking();
  };

  // 承認待ちの入力案は、会社・画面が変わったら破棄する
  const pendingProposal = useOperationProposalStore((s) => s.pending);
  useEffect(() => {
    const p = useOperationProposalStore.getState().pending;
    if (p && p.pathname !== pathname) useOperationProposalStore.getState().clearPending();
  }, [pathname]);
  const postProposalResult = useCallback((message: string) => {
    const ticket = openCeoChatRequest(useCeoChatStore.getState().ownerKey);
    if (ticket) updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: message }]);
  }, []);

  // 音声会話：利用者の発言は自動で送り、AIの回答は自動で読み上げる（「会話を終了する」まで続く）
  const sendRef = useRef<((text: string, overrideMeta?: unknown, options?: { userTurnRecorded?: boolean }) => Promise<boolean>) | null>(null);
  const conversationActiveRef = useRef(false);
  const voiceStopRef = useRef<((message?: string) => void) | null>(null);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const answerOfTurn = (beforeCount: number): string | null => {
    const st = useCeoChatStore.getState();
    if (st.ownerKey !== ownerKeyRef.current || st.messages.length <= beforeCount) return null;
    const last = st.messages[st.messages.length - 1];
    return last && last.role === 'assistant' && last.answered ? last.content : null;
  };
  const voice = useVoiceConversation(async (text) => {
    const sendNow = sendRef.current;
    if (!sendNow) return null;
    const beforeCount = useCeoChatStore.getState().messages.length;
    const ok = await sendNow(text);
    return ok ? answerOfTurn(beforeCount) : null;
  });
  const gptLiveAllowed = gptLiveAllowedFor(companyId);
  const currentExecKey = (): string => {
    const selNow = useSelectedProjectStore.getState().selection;
    return selNow && selNow.companyId === activeCompanyIdRef.current ? consultKeyOf(selNow) : '';
  };
  const liveVoice = useGptLiveConversation({
    companyId: companyId ?? null,
    strategyId: strategyId ?? null,
    getHistory: () => useCeoChatStore.getState().messages.map(({ role, content }) => ({ role, content })),
    onTranscript: (role, content) => {
      const ticket = openCeoChatRequest(useCeoChatStore.getState().ownerKey);
      if (!ticket) return;
      const execKey = role === 'user' ? currentExecKey() : '';
      updateCeoChatMessages(ticket, (current) => [
        ...current,
        {
          role,
          content,
          ...(role === 'assistant' ? { answered: true } : {}),
          ...(execKey ? { execKey } : {}),
        },
      ]);
    },
    onConsult: async (text) => {
      const sendNow = sendRef.current;
      if (!sendNow) return null;
      const beforeCount = useCeoChatStore.getState().messages.length;
      const ok = await sendNow(text, undefined, { userTurnRecorded: true });
      return ok ? answerOfTurn(beforeCount) : null;
    },
  });
  useEffect(() => {
    conversationActiveRef.current = voice.status !== 'off';
    voiceStopRef.current = voice.stop;
  }, [voice.status, voice.stop]);
  const stopReadingAll = () => {
    if (voice.status !== 'off') voice.stop();
    if (liveVoice.status !== 'off') liveVoice.stop();
    stopSpeaking();
    setSpeaking(false);
  };
  useEffect(() => {
    voiceStopRef.current = (message) => {
      voice.stop(message);
      liveVoice.stop(message);
      stopSpeaking();
      setSpeaking(false);
    };
  }, [voice.stop, liveVoice.stop]);

  // Any explicit clear or owner change invalidates the ticket and interrupts the active request.
  useEffect(() => useCeoChatStore.subscribe((state, previous) => {
    if (state.generation === previous.generation) return;
    askAbortRef.current?.abort();
    askAbortRef.current = null;
    voiceStopRef.current?.();
  }), []);

  useEffect(() => {
    const endConsultation = () => clearCeoChat();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Hiding a tab stops capture/playback, but text history remains in this page's memory.
        voiceStopRef.current?.();
        stopSpeaking();
        setSpeaking(false);
      }
    };
    window.addEventListener(CEO_CHAT_END_EVENT, endConsultation);
    window.addEventListener('popstate', endConsultation);
    window.addEventListener('pagehide', endConsultation);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener(CEO_CHAT_END_EVENT, endConsultation);
      window.removeEventListener('popstate', endConsultation);
      window.removeEventListener('pagehide', endConsultation);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const applyReplyMode = voice.setReplyMode;
  useEffect(() => {
    if (!user?.id) return;
    applyReplyMode(readReplyMode(window.localStorage, user.id));
  }, [user?.id, applyReplyMode]);
  const changeReplyMode = (mode: ReplyMode) => {
    applyReplyMode(mode);
    if (user?.id) writeReplyMode(window.localStorage, user.id, mode);
  };
  // Keep the initial route; every later in-app route change ends the consultation.
  const prevPathnameRef = useRef(pathname);
  useClientLayoutEffect(() => {
    if (pathname == null) return;
    const from = prevPathnameRef.current;
    prevPathnameRef.current = pathname;
    if (from === pathname || from == null) return;
    clearCeoChat();
  }, [pathname]);
  useEffect(() => {
    voiceStopRef.current?.('ログイン中のアカウントが切り替わったため、会話を終了しました。');
    stopSpeaking();
    setSpeaking(false);
  }, [user?.id]);


  // 会社が切り替わったら、入力と進行中の応答を無効化する。会話履歴の破棄はストア側が行う。
  const activeCompanyIdRef = useRef<string | null>(companyId ?? null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachedDocumentsRef = useRef<{ companyId: string; files: File[] } | null>(null);
  useEffect(() => {
    const nextCompanyId = companyId ?? null;
    if (activeCompanyIdRef.current === nextCompanyId) return;
    activeCompanyIdRef.current = nextCompanyId;
    askAbortRef.current?.abort();
    askAbortRef.current = null;
    setNotice(null);
    setInput('');
    useOperationProposalStore.getState().clearPending();
    voiceStopRef.current?.('会社が切り替わったため、会話を終了しました。');
    stopSpeaking();
    setSpeaking(false);
  }, [companyId]);

  // 切替が確定（ストアの企業が画面の企業と一致）したら、切替中の通知を消す
  const storeCompanyId = useStrategyStore((s: StrategyState) => s.companyId);
  useEffect(() => {
    if (storeCompanyId === (companyId ?? null)) setNotice(null);
  }, [storeCompanyId, companyId]);

  useEffect(() => {
    setMounted(true);
    return () => {
      unmountedRef.current = true;
      askAbortRef.current?.abort();
      askAbortRef.current = null;
      clearCeoChat();
      voiceStopRef.current?.();
      stopSpeaking();
    };
  }, []);

  const userOK = mounted && Boolean(user?.id);
  const strategyOK = mounted && strategyId != null && String(strategyId).length > 0;
  const inputOK = Boolean(input.trim());
  const readyAll = userOK && strategyOK && !sending;
  const showVoice = !voiceOff && userOK && !!user?.id;
  const showTextInput = !showVoice || inputMode === 'text';

  const aiTask = useAiProcessingStore((s) => {
    for (let i = s.tasks.length - 1; i >= 0; i -= 1) {
      if (s.tasks[i].mode !== 'export') return s.tasks[i];
    }
    return null;
  });
  const aiDone = useAiProcessingStore((s) => s.doneAt !== null);
  const avatarStatus =
    !userOK ? ('loading' as const)
    : sending ? ('thinking' as const)
    : aiTask ? (aiTask.mode === 'analyze' ? ('thinking' as const) : ('loading' as const))
    : aiDone ? ('responding' as const)
    : ctxUpdated ? ('responding' as const)
    : ('idle' as const);
  const avatarFrozen = (voice.status === 'off' || voice.status === 'paused') && avatarStatus === 'idle';

  /** ====== strategyId を待機（provision は不要） ====== */
  useEffect(() => {
    if (!storeHydrated || !userOK) return;
    if (strategyOK) return;

    // ★ FIX: refetchFromServer が既に strategyId を復元するため、provision は不要
    // strategyId がない場合は単に待機
    if (shouldWaitForRestore) {
      console.log('[CEOChatPanel] waiting for strategyId restore', {
        restoreReady,
        isFetchingFromServer,
        strategyId,
      });
    }
  }, [storeHydrated, userOK, strategyOK, shouldWaitForRestore]);

  /** ====== スクロール追従（一覧の中だけをスクロールし、親要素の位置を動かさない） ====== */
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  /** ====== コンテキスト更新イベント ====== */
  useEffect(() => {
    const off1 = on('agent:prompt:refresh', () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        setCtxUpdated(true);
        setRefreshTick((t) => t + 1);
        window.setTimeout(() => setCtxUpdated(false), 1800);
      }, 300);
    });
    return () => { off1(); if (debounceRef.current) window.clearTimeout(debounceRef.current); };
  }, []);


  /** ====== textarea オートリサイズ ====== */
  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 20 * 6) + 'px';
  }, []);
  useEffect(() => { autoResize(); }, [input, autoResize]);

  /** ====== 送信 ====== */
  // ★ Sprint 3A': meta オプション対応に拡張
  const send = useCallback(async (text: string, overrideMeta?: any, options?: { userTurnRecorded?: boolean }): Promise<boolean> => {
    const trimmed = text.trim();
    if (!trimmed || useCeoChatStore.getState().pending) {
      return false;
    }
    setNotice(null);
    stopSpeaking();
    let keepDraft = false;

    const controller = new AbortController();
    askAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), ASK_TIMEOUT_MS);

    // 送信開始時の会話の所有者（userId + companyId）と世代。応答時点で変わっていれば結果を捨てる
    const ticket = openCeoChatRequest(ownerKey);
    const userTurnRecorded = options?.userTurnRecorded === true;
    const current = userTurnRecorded ? withoutLastUserMessage(getCeoChatMessages(ticket)) : getCeoChatMessages(ticket);
    const selNow = useSelectedProjectStore.getState().selection;
    const execKey = selNow && selNow.companyId === activeCompanyIdRef.current ? consultKeyOf(selNow) : '';
    const userMsg: Msg = { role: 'user', content: trimmed, ...(execKey ? { execKey } : {}) };
    let openMessage = openProposalMessageOf(current, execKey);
    const requestCompanyId = activeCompanyIdRef.current;
    const isStale = () =>
      activeCompanyIdRef.current !== requestCompanyId ||
      (ticket !== null && !isCeoChatRequestCurrent(ticket));

    const meetingEnabled = process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS === 'true' && pathname === '/execution';
    const capture = meetingEnabled ? useSelectedProjectStore.getState().meetingCapture : null;
    const meeting = capture && isSameDraftTarget(capture.target, selNow) &&
      capture.target.companyId === requestCompanyId && capture.target.strategyId === useStrategyStore.getState().strategyId
      ? capture : null;
    const meetingCommand = meetingEnabled && (meeting || !/^[・●]|^[-*]\s/.test(trimmed))
      ? projectMeetingCommand(trimmed) : null;
    setCeoChatPending(ticket, true);
    if (!userTurnRecorded && !meetingCommand) updateCeoChatMessages(ticket, (msgs) => [...msgs, userMsg]);

    try {
      if (!userOK) throw new AskFailureError({ kind: 'http', status: 401 });
      if (meetingCommand) {
        if (!meeting) {
          keepDraft = true;
          updateCeoChatMessages(ticket, (msgs) => [...msgs, {
            role: 'assistant', content: 'プロジェクト詳細で「会議メモを開く」を押してから、もう一度送信してください。',
          }]);
          return true;
        }
        const accepted = meetingCommand === 'notes'
          ? meeting.note(trimmed.replace(/^(?:会議メモ[：:]|[・●]|[-*]\s)/, ''))
          : await meeting.generate();
        if (!isStale()) {
          const message = meetingCommand === 'notes'
            ? (accepted ? '会議メモに追記しました。' : '会議メモに追記できませんでした。入力欄を確認してください。')
            : (accepted ? 'プロジェクトミーティング欄に議事録案を用意しました。' : '議事録案を反映できませんでした。会議メモや作成状況を確認してください。');
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: message }]);
        }
        return true;
      }
      // 画面を開くだけの指示は、AIを呼ばずに既存の画面へ移動する（データは変更しない）
      const navigation = resolveVoiceNavigation(trimmed, useStrategyStore.getState().departments as unknown as VoiceDepartment[], pathname ?? null);
      if (navigation) {
        if (navigation.kind === 'clarify') {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: navigation.message }]);
        } else {
          router.push(navigation.href);
          const target = [navigation.departmentName, navigation.projectTitle].filter(Boolean).join(' / ');
          const hint = navigation.departmentName && !navigation.projectTitle ? '該当の部門は画面で選択してください。' : '';
          updateCeoChatMessages(ticket, (msgs) => [
            ...msgs,
            { role: 'assistant', content: `「${navigation.screenLabel}」を開きました。${target ? `対象：${target}。` : ''}${hint}` },
          ]);
        }
        return true;
      }

      // ★ Option 2: restore 完了を待つ中は送信不可
      if (shouldWaitForRestore) {
        updateCeoChatMessages(ticket, (msgs) => [
          ...msgs.slice(0, -1),
          { role: 'assistant', content: '戦略データを読み込み中です…少々お待ちください。' },
        ]);
        return true;
      }

      const { data: sdata } = await supabase.auth.getSession();
      // await 中に企業が切り替わった場合、切替前の企業のリクエストを組み立てない
      if (isStale()) return true;
      const accessToken = sdata?.session?.access_token;
      if (!accessToken) throw new AskFailureError({ kind: 'http', status: 401 });

      if (!strategyOK) {
        // ★ FIX: strategyOK でない場合は待機メッセージを表示（provision は呼ばない）
        updateCeoChatMessages(ticket, (msgs) => [
          ...msgs.slice(0, -1),
          { role: 'assistant', content: '戦略データを読み込み中です…少々お待ちください。' },
        ]);
        return true;
      }

      const companyGate = evaluateAskCompanyGate(
        activeCompanyIdRef.current,
        useStrategyStore.getState().companyId
      );
      if (!companyGate.ok) {
        if (isStale()) return true;
        keepDraft = true;
        updateCeoChatMessages(ticket, (msgs) => msgs.slice(0, -1));
        setNotice(companyGate.message);
        return false;
      }

      const latestStrategyId = useStrategyStore.getState().strategyId;

      const stage2Before = useStrategyStore.getState();
      const focus = useConsultFocusStore.getState().entries['stage2-questions'];
      const stage2Context = stage2ContextOf(stage2Before, pathname === '/stage2' && focus?.pathname === pathname
        ? focus.question?.id ?? null : null);
      const replyToOperation = (content: string) =>
        updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
      const presentStage2Input = (op: SavedStage2Op, announce = true) => {
        if (useUserStore.getState().role !== 'admin' || !user?.id) {
          replyToOperation('この操作は管理者が行えます。内容は管理者に依頼してください。');
          return;
        }
        if (window.location.pathname !== pathname) {
          replyToOperation('画面が切り替わったため、入力案を表示しませんでした。もう一度指示してください。');
          return;
        }
        const result = prepareStage2InputProposal(op, stage2Before, useStrategyStore.getState(), user.id, window.location.pathname);
        if (!('proposal' in result)) {
          replyToOperation(result.message);
          return;
        }
        useOperationProposalStore.getState().setPending(result.proposal);
        if (announce) replyToOperation(proposalIntroText(result.proposal));
      };

      if (useOperationProposalStore.getState().pending?.kind === 'stage2.input' &&
          /^(?:(?:入力案を)?(?:取り消|取消)(?:す|して)|キャンセル(?:して)?|やめ(?:て|ます))[。！!]*$/.test(trimmed)) {
        replyToOperation('入力案の「取り消す」を押してください。');
        return true;
      }

      // 開いている経営課題の提案が複数あり、「これ」が指すものが決まらないときは、候補名を示して一度確認する（選ぶまで反映しない）
      if (isProposalRegistration(trimmed)) {
        const issueCandidates = openIssueProposalsOf(current, execKey);
        if (issueCandidates.length >= 1) {
          const topic = newTopicSince(current, issueCandidates[0], execKey);
          const target = registrationTargetOf(trimmed, issueCandidates, topic);
          if (target.kind === 'ask') {
            const names = target.titles.map((t) => `「${t}」`);
            if (target.topic) names.push(`「${target.topic}」（登録するには「経営課題として〇〇を追加して」と内容を指定してください）`);
            updateCeoChatMessages(ticket, (msgs) => [
              ...msgs,
              { role: 'assistant', content: `どの経営課題を登録しますか。${names.join('、')}のうち、登録するものを教えてください。` },
            ]);
            return true;
          }
          openMessage = target.message;
        }
      }

      // 経営課題の提案の後に新しい話題が出ていて、同意（「はい」）が来たときは、古い提案を自動的に選ばず、候補を示して確認する
      if (openMessage?.operationProposal?.op.kind === 'stage1.issue' && isProposalConsent(trimmed)) {
        const topic = newTopicSince(current, openMessage, execKey);
        if (topic) {
          const title = (openMessage.operationProposal.op as { title?: string }).title ?? '';
          updateCeoChatMessages(ticket, (msgs) => [
            ...msgs,
            { role: 'assistant', content: `どの経営課題を登録しますか。「${title}」、または「${topic}」（登録するには「経営課題として〇〇を追加して」と内容を指定してください）のうち、登録するものを教えてください。` },
          ]);
          return true;
        }
      }

      // 直前の回答が示した操作の提案への返事。同意なら、提案時の内容のまま反映する（AIは呼ばない）。
      // 否定・話題変更は提案を閉じ、通常の相談として続ける
      if (openMessage?.operationProposal && isProposalConsent(trimmed) &&
          openMessage.operationProposal.op.kind !== 'stage1.issue' && newTopicSince(current, openMessage, execKey)) {
        replyToOperation('どの項目に何を反映するか、もう一度指定してください。');
        return true;
      }
      if (openMessage?.operationProposal && requestCompanyId && latestStrategyId && user?.id) {
        const proposal = openMessage.operationProposal;
        const decision = decideProposalReply({
          proposal,
          text: trimmed,
          now: Date.now(),
          identity: { userId: user.id, companyId: requestCompanyId, strategyId: latestStrategyId },
          signatureNow: proposalSignatureOf(proposal.op, useStrategyStore.getState()),
        });
        const reply = (content: string) => updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
        const setStatus = (status: ChatProposal['status']) =>
          updateCeoChatMessages(ticket, (msgs) =>
            msgs.map((m) => (m === openMessage ? { ...m, operationProposal: { ...proposal, status } } : m)),
          );
        if (decision.kind === 'discard') {
          setStatus('closed');
          reply(PROPOSAL_DISCARD_MESSAGE[decision.reason]);
          return true;
        }
        if (decision.kind === 'accept') {
          setStatus('accepted');
          if (proposal.op.kind === 'stage1.issue') {
            updateCeoChatMessages(ticket, (msgs) => closeOtherOpenIssues(msgs, execKey, proposal.key));
          }
          const op = proposal.op;
          const goTo = (path: string) => {
            if (window.location.pathname !== path) router.push(path);
          };
          const required = op.kind === 'stage1.issue' ? 'manager' : 'admin';
          if (!roleMeetsRequirement(useUserStore.getState().role ?? null, required)) {
            reply(OPERATION_ROLE_DENIED);
            return true;
          }
          if (op.kind === 'stage1.issue') {
            const st = useStrategyStore.getState();
            const instruction = issueProposalOf(op.title, op.description, {
              companyId: requestCompanyId,
              strategyId: latestStrategyId,
              ceoIntent: st.ceoIntent ?? '',
              revenueYenByYear: revenueYenByYear(st.financePL as RevenueRow[] | undefined),
              stage1IssueTitles: ((st.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? ''),
            });
            if (instruction.kind === 'clarify') {
              reply(instruction.message);
            } else {
              const applied = await applyDirectProposal(instruction.proposal);
              if (applied.ok) goTo(instruction.proposal.pathname);
              reply(applied.message);
            }
          } else if (isSavedStage2Op(op)) {
            presentStage2Input(op);
          } else if (op.kind === 'target.remove') {
            // 削除は、利用者が承認カードで確かめてから行う（同意だけでは削除しない）
            useOperationProposalStore.getState().setPending({
              kind: 'stage2.remove',
              pathname: '/stage2',
              companyId: requestCompanyId,
              strategyId: latestStrategyId,
              op,
              impact: `業績目標「${op.label}」を削除します。削除した目標は、画面の一覧から消えます。`,
            });
            goTo('/stage2');
            reply(`業績目標「${op.label}」の削除は、内容を確かめて「削除を承認」を押した時に行います（まだ削除していません）。`);
          } else {
            const applied = await applyStage2Op(op);
            if (applied.ok) goTo('/stage2');
            reply(applied.message);
          }
          return true;
        }
        if (decision.kind !== 'hold') setStatus(decision.kind === 'decline' ? 'declined' : 'closed');
        if (decision.kind === 'decline' && proposal.op.kind === 'stage1.issue') {
          updateCeoChatMessages(ticket, (msgs) => closeOtherOpenIssues(msgs, execKey, proposal.key));
        }
      }

      // 表示中のSTAGE4の施策に対するKPI目標の指示は、STAGE2の目標入力より先にSTAGE4で扱う
      const stage4KpiTargetRequest = !!requestCompanyId && !!latestStrategyId && window.location.pathname === '/okr' &&
        consultPayloadFor(useConsultFocusStore.getState().entries, window.location.pathname, latestStrategyId)?.stage === 4 &&
        parseStage4Intent(trimmed)?.kind === 'kpi-target';

      // STAGE2の入力・生成・確定の依頼。保存を伴う入力操作は差分を表示して承認を待つ。
      if (requestCompanyId && latestStrategyId && !stage4KpiTargetRequest) {
        const stage2Now = stage2Before;
        const stage2Input = resolveStage2Input(trimmed, stage2Context);
        if (stage2Input) {
          const reply = (content: string) => updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
          const goStage2 = () => {
            if (window.location.pathname !== '/stage2') router.push('/stage2');
          };
          if (stage2Input.kind === 'clarify') {
            reply(stage2Input.message);
          } else if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'admin')) {
            reply('この操作は管理者が行えます。内容は、管理者に依頼してください。');
          } else if (stage2Input.kind === 'action') {
            const action = stage2Input.action;
            if (action.kind === 'commit') {
              // 確定は明示の承認（カード）を必要とする。承認されるまで何もしない
              useOperationProposalStore.getState().setPending({
                kind: 'stage2.commit',
                pathname: '/stage2',
                companyId: requestCompanyId,
                strategyId: latestStrategyId,
                impact: '全社戦略を確定し、STAGE3へ引き渡します。確定した内容は、STAGE3の事業別戦略の基になります。',
              });
              goStage2();
              reply('全社戦略の確定とSTAGE3への引き渡しは、内容を確かめて「確定を承認」を押した時に行います（まだ確定していません）。');
            } else if (action.kind === 'final' && (stage2Now.finalStoryEdited ?? []).length > 0) {
              useAiHighlightStore.getState().flash('stage2.final');
              goStage2();
              reply('編集済みの経営戦略書があるため、再生成すると編集内容が置き換わります。内容を確かめたうえで、STAGE2の「最終確定」の画面の再生成ボタンで実行してください。');
            } else {
              useStage2CommandStore.getState().request({ kind: action.kind, companyId: requestCompanyId, strategyId: latestStrategyId, userId: user?.id ?? '' });
              goStage2();
              reply(
                action.kind === 'draft'
                  ? '戦略のたたき台を作成します。完了すると、戦略議論の画面に表示されます。'
                  : '経営戦略書を作成します。完了すると、最終確定の画面に表示されます。',
              );
            }
          } else if (stage2Input.kind === 'focus') {
            useAiHighlightStore.getState().flash(`stage2.question.${stage2Input.questionId}`);
            goStage2();
            reply('質問を表示しました。回答は、この質問を選んだ状態で指示してください。');
          } else if (stage2Input.kind === 'approval') {
            // 業績目標の削除は明示の承認（カード）を必要とする
            useOperationProposalStore.getState().setPending({
              kind: 'stage2.remove',
              pathname: '/stage2',
              companyId: requestCompanyId,
              strategyId: latestStrategyId,
              op: stage2Input.op,
              impact: `業績目標「${stage2Input.op.label}」を削除します。削除した目標は、画面の一覧から消えます。`,
            });
            goStage2();
            reply(`業績目標「${stage2Input.op.label}」の削除は、内容を確かめて「削除を承認」を押した時に行います（まだ削除していません）。`);
          } else if (isSavedStage2Op(stage2Input.op)) {
            presentStage2Input(stage2Input.op);
          } else {
            const applied = await applyStage2Op(stage2Input.op);
            if (applied.ok) goStage2();
            reply(applied.message);
          }
          return true;
        }
      }

      if (stage2RequestArea(trimmed) && !roleMeetsRequirement(useUserStore.getState().role ?? null, 'admin')) {
        replyToOperation('この操作は管理者が行えます。内容は管理者に依頼してください。');
        return true;
      }

      // STAGE1の入力・修正の依頼：承認カードを出さず、入力欄へ直接反映する（保存は画面の保存で行う）
      if (requestCompanyId && latestStrategyId) {
        const stage1Now = useStrategyStore.getState();
        const stage1Input = resolveStage1Input(trimmed, {
          segmentNames: ((stage1Now.businessSegments ?? []) as Array<{ name: string }>).map((s) => s.name),
          issueTitles: ((stage1Now.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? ''),
          profileValues: {
            isListed: stage1Now.isListed ?? false,
            ticker: stage1Now.ticker ?? '',
            pbrManual: stage1Now.pbrManual ?? '',
          },
          financeYen: ({ table, key, year, segment }) => {
            const rows = segment
              ? ((((table === 'pl' ? stage1Now.segmentPL : stage1Now.segmentBS) ?? {}) as Record<string, Array<Record<string, unknown>>>)[segment] ?? [])
              : (((table === 'pl' ? stage1Now.financePL : stage1Now.financeBS) ?? []) as Array<Record<string, unknown>>);
            const v = rows.find((r) => r.year === year)?.[key];
            return typeof v === 'number' ? v : null;
          },
        });
        if (stage1Input) {
          const reply = (content: string) => updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
          if (stage1Input.kind === 'clarify') {
            reply(stage1Input.message);
          } else if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'manager')) {
            reply(OPERATION_ROLE_DENIED);
          } else if (stage1Input.kind === 'action') {
            if (stage1Input.action.kind === 'handover') {
              if (((stage1Now.stage1Issues ?? []) as unknown[]).length === 0) {
                reply('STAGE2で経営戦略を考える前に、経営課題を1件以上入力してください。');
              } else {
                if (window.location.pathname !== '/stage1') router.push('/stage1');
                useAiHighlightStore.getState().flash('stage1.handover');
                reply('STAGE2への引き渡しは、STAGE1の「この分析をもとに、経営戦略を考える」ボタンで行います。内容を確かめてから押してください。');
              }
            } else if (stage1Input.action.kind === 'undo') {
              const plan = planUndo();
              if (!plan.ok) {
                reply(plan.message);
              } else {
                const undone = await applyUndoRecord(plan.record);
                if (undone.ok) {
                  useAiUndoStore.getState().clear();
                  if (window.location.pathname !== '/stage1') router.push('/stage1');
                }
                reply(undone.message);
              }
            } else {
              const saved = await useStrategyStore.getState().saveStrategyData({ reason: 'stage1:manual', force: true } as never);
              reply(saved.ok ? '保存しました。' : '保存できませんでした。画面の全体保存をお試しください。');
            }
          } else if (stage1Input.kind === 'remove') {
            const plan = planRemoval(stage1Input.target);
            if (!plan.ok) {
              reply(plan.message);
            } else {
              useOperationProposalStore.getState().setPending({
                kind: 'stage1.remove',
                pathname: '/stage1',
                companyId: requestCompanyId,
                strategyId: latestStrategyId,
                op: plan.op,
                impact: plan.impact,
              });
              if (window.location.pathname !== '/stage1') router.push('/stage1');
              reply(`${plan.impact} 内容を確かめ、「削除を承認」を押すと削除されます（まだ削除していません）。`);
            }
          } else if (stage1Input.confirm && (stage1Input.op.kind === 'finance' || stage1Input.op.kind === 'profile')) {
            useOperationProposalStore.getState().setPending({
              kind: 'stage1.op',
              pathname: '/stage1',
              companyId: requestCompanyId,
              strategyId: latestStrategyId,
              op: stage1Input.op,
            });
            if (window.location.pathname !== '/stage1') router.push('/stage1');
            const subject = stage1Input.op.kind === 'finance' ? stage1Input.op.label : stage1Input.op.display;
            reply(`${subject}の変更案を作りました（まだ反映していません）。内容を確かめ、「既存の値を置き換えて反映」を押すと入力欄に反映されます。`);
          } else {
            const applied = await applyStageOp(stage1Input.op);
            if (applied.ok && window.location.pathname !== '/stage1') router.push('/stage1');
            reply(applied.message);
          }
          return true;
        }
      }

      // 試算条件（STAGE6）：目標値の変更案を承認後に画面へ反映する（DB保存は本人が行う）
      const comparison = parseScenarioComparison(trimmed);
      if (comparison && requestCompanyId) {
        const current = useStrategyStore.getState();
        try {
          const content = compareStage6Scenarios({ financePL: current.financePL ?? [], financeBS: current.financeBS ?? [], departments: current.departments ?? [], fiscalYearEnd: current.fiscalYearEnd, companyTargets: current.companyTargets ?? [], currentYear: new Date().getFullYear() }, current.csvFinanceData, requestCompanyId, comparison);
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content }]);
        } catch { updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '試算条件を検証できず比較に失敗しました。条件は保存していません。' }]); }
        return true;
      }
      const stage6Csv = useStrategyStore.getState().csvFinanceData;
      const stage6Working = stage6InputSource(stage6Csv, requestCompanyId, latestStrategyId);
      const stage6Intent = parseStage6Input(trimmed, stage6Working);
      if (stage6Intent && requestCompanyId && latestStrategyId) {
        if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'manager')) {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: OPERATION_ROLE_DENIED }]);
          return true;
        }
        const beforeValue = stage6RawValue(stage6Working, stage6Intent.field, requestCompanyId, stage6Intent.year);
        const savedBeforeValue = stage6RawValue(stage6Csv, stage6Intent.field, requestCompanyId, stage6Intent.year);
        if (beforeValue === stage6Intent.value) {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: `${stage6Intent.label}は、すでに同じ値です。` }]);
          return true;
        }
        const proposal: OperationProposal = {
          kind: 'stage6.input',
          pathname: '/stage6',
          companyId: requestCompanyId,
          strategyId: latestStrategyId,
          field: stage6Intent.field,
          label: stage6Intent.label,
          beforeValue,
          savedBeforeValue,
          value: stage6Intent.value,
          ...(stage6Intent.year !== undefined ? { year: stage6Intent.year } : {}),
        };
        useOperationProposalStore.getState().setPending(proposal);
        if (window.location.pathname !== '/stage6') router.push('/stage6');
        updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: proposalIntroText(proposal) }]);
        return true;
      }

      // KPI実績の登録（STAGE5）：入力案を作る（保存はしない。承認は入力案のカードで行う）
      const progressCommentIntent = parseStage5ProgressCommentIntent(trimmed);
      if (progressCommentIntent && requestCompanyId && latestStrategyId && user?.id) {
        if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'member')) {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: OPERATION_ROLE_DENIED }]);
          return true;
        }
        const result = await requestStage5ProgressComment({
          text: trimmed, intent: progressCommentIntent, companyId: requestCompanyId, strategyId: latestStrategyId,
          userId: user.id, role: useUserStore.getState().role ?? null, departments: useStrategyStore.getState().departments,
          selectedProjectId: useSelectedProjectStore.getState().selection?.projectId ?? null,
          conversationProjectId: conversationProjectIdOf(current, requestCompanyId, latestStrategyId),
          contextTitle: new URLSearchParams(window.location.search).get('project'),
        });
        if (result.kind === 'proposal') {
          useOperationProposalStore.getState().setPending(result.proposal);
          if (window.location.pathname !== '/execution') router.push('/execution');
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: proposalIntroText(result.proposal) }]);
        } else updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: result.text }]);
        return true;
      }

      // KPI実績の登録（STAGE5）：入力案を作る（保存はしない。承認は入力案のカードで行う）
      const stage5FinanceIntent = parseStage5FinanceActualIntent(trimmed);
      if (stage5FinanceIntent && requestCompanyId && latestStrategyId) {
        if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'manager')) {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: OPERATION_ROLE_DENIED }]);
          return true;
        }
        const result = requestStage5FinanceActual({
          text: trimmed,
          intent: stage5FinanceIntent,
          userId: user?.id ?? '',
          companyId: requestCompanyId,
          strategyId: latestStrategyId,
          departments: useStrategyStore.getState().departments,
          selectedProjectId: useSelectedProjectStore.getState().selection?.projectId ?? null,
          conversationProjectId: conversationProjectIdOf(current, requestCompanyId, latestStrategyId),
          contextTitle: new URLSearchParams(window.location.search).get('project'),
        });
        if (result.kind === 'proposal') {
          useOperationProposalStore.getState().setPending(result.proposal);
          if (window.location.pathname !== '/execution') router.push('/execution');
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: proposalIntroText(result.proposal) }]);
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: result.text }]);
        }
        return true;
      }

      // KPI実績の登録（STAGE5）：入力案を作る（保存はしない。承認は入力案のカードで行う）
      const stage5Intent = parseStage5KrIntent(trimmed);
      if (stage5Intent && requestCompanyId && latestStrategyId && user?.id) {
        const who = useUserStore.getState();
        const result = await requestStage5Kr({
          intent: stage5Intent,
          text: trimmed,
          companyId: requestCompanyId,
          strategyId: latestStrategyId,
          departments: useStrategyStore.getState().departments,
          selectedProjectId: useSelectedProjectStore.getState().selection?.projectId ?? null,
          conversationProjectId: conversationProjectIdOf(current, requestCompanyId, latestStrategyId),
          contextTitle: new URLSearchParams(window.location.search).get('project'),
          year: new Date().getFullYear(),
          actor: { userId: who.user?.id ?? '', role: who.role ?? null },
        });
        if (result.kind === 'proposal') {
          useOperationProposalStore.getState().setPending(result.proposal);
          if (window.location.pathname !== '/execution') router.push('/execution');
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: proposalIntroText(result.proposal) }]);
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: result.text }]);
        }
        return true;
      }
      // 実行計画書（STAGE4）への指示：変更案を作る（保存はしない。承認は入力案のカードで行う）
      const stage4Intent = parseStage4Intent(trimmed);
      if (stage4Intent && requestCompanyId && latestStrategyId && user?.id) {
        if (!roleMeetsRequirement(useUserStore.getState().role ?? null, 'manager')) {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: OPERATION_ROLE_DENIED }]);
          return true;
        }
        const pendingNow = useOperationProposalStore.getState().pending;
        const stage4Focus = consultPayloadFor(useConsultFocusStore.getState().entries, window.location.pathname, latestStrategyId);
        const stage4FocusMatches = stage4Focus?.stage === 4 && stage4Focus.pathname === '/okr' &&
          useStrategyStore.getState().companyId === requestCompanyId && stage4Focus.projectId
          ? stage4Focus.projectId : null;
        const result = await requestStage4({
          intent: stage4Intent,
          text: trimmed,
          companyId: requestCompanyId,
          strategyId: latestStrategyId,
          actor: { userId: user.id, memberships: [{ companyId: requestCompanyId, role: useUserStore.getState().role ?? 'member' }] },
          projects: stage4ProjectRefs(useStrategyStore.getState().departments),
          excludedTitles: stage4ExcludedTitles(useStrategyStore.getState().departments),
          selectedProjectId: stage4FocusMatches,
          viewedProjectCompanyId: stage4FocusMatches ? requestCompanyId : null,
          viewedProjectStrategyId: stage4FocusMatches ? latestStrategyId : null,
          conversationProjectId: conversationProjectIdOf(current, requestCompanyId, latestStrategyId),
          now: new Date(),
          pathnameNow: window.location.pathname,
          hasPendingStage4: pendingNow?.kind === 'stage4.plan' || pendingNow?.kind === 'stage4.adopt',
        });
        if (result.kind === 'proposal') {
          useOperationProposalStore.getState().setPending(result.proposal);
          if (window.location.pathname !== '/okr') {
            router.push(
              stage4PlanHref({
                departmentName: result.proposal.departmentName,
                projectId: result.proposal.projectId,
                title: result.proposal.projectTitle,
              }),
            );
          }
          updateCeoChatMessages(ticket, (msgs) => [
            ...msgs,
            { role: 'assistant', content: proposalIntroText(result.proposal) },
          ]);
        } else if (result.kind === 'navigate') {
          if (window.location.pathname !== '/okr') router.push(result.href);
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: result.text }]);
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: result.text }]);
        }
        return true;
      }

      const logEdit = parseLogEdit(trimmed);
      if (logEdit && requestCompanyId && latestStrategyId) {
        setPendingLogEdit({ command: logEdit, companyId: requestCompanyId, strategyId: latestStrategyId });
        updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '履歴の変更案を確認してください。本人の記録だけ編集でき、管理者フィードバックには管理者権限が必要です。' }]);
        return true;
      }
      // 音声・文字の指示から入力案を作る（保存はしない。承認は入力案のカードで行う）
      if (latestStrategyId && requestCompanyId) {
        const st = useStrategyStore.getState();
        let operationDepartments = contextDepartments(st.departments as unknown as Parameters<typeof contextDepartments>[0]);
        let candidateVersion: number | undefined;
        if (/候補施策/.test(trimmed)) {
          const session = await supabase.auth.getSession();
          const token = session.data.session?.access_token;
          const response = await fetch(`/api/stage3/strategy-book?companyId=${encodeURIComponent(requestCompanyId)}&strategyId=${encodeURIComponent(latestStrategyId)}`, { headers: { Authorization: `Bearer ${token ?? ''}` } });
          if (!response.ok) {
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '候補施策を読み込めませんでした。保存せずに終了しました。再度お試しください。' }]);
            return true;
          }
          const workspace = await response.json();
          const drafts = workspace.state?.drafts ?? [];
          const candidates = [...drafts].sort((a, b) => b.version - a.version)[0]?.newProjects ?? [];
          candidateVersion = workspace.version;
          operationDepartments = operationDepartments.map((dept) => ({ ...dept, projects: candidates.filter((c: { departmentKey: string }) => c.departmentKey === departmentKeyOf(dept as unknown as Record<string, unknown>)).map((c: { candidateId: string; project: Record<string, unknown> }) => ({ ...c.project, id: c.candidateId, title: String(c.project.title ?? '') })) }));
        }
        if (!/候補施策/.test(trimmed) && /施策/.test(trimmed)) {
          const session = await supabase.auth.getSession();
          const token = session.data.session?.access_token;
          const response = await fetch(`/api/stage3/strategy-book?companyId=${encodeURIComponent(requestCompanyId)}&strategyId=${encodeURIComponent(latestStrategyId)}`, { headers: { Authorization: `Bearer ${token ?? ""}` } }).catch(() => null);
          if (response?.ok) {
            const workspace = await response.json();
            const edits = (workspace.state?.projectEdits ?? []) as Array<{ departmentKey: string; projectId: string; fields: Record<string, unknown> }>;
            operationDepartments = operationDepartments.map((dept) => {
              const key = departmentKeyOf(dept as unknown as Record<string, unknown>);
              return { ...dept, projects: (dept.projects ?? []).map((project) => {
                const edit = edits.find((e) => e.departmentKey === key && e.projectId === stableIdText(project.id));
                return edit ? { ...project, ...edit.fields } : project;
              }) };
            });
          }
        }
        const instruction = resolveOperationInstruction(trimmed, {
          candidateVersion,
          companyId: requestCompanyId,
          strategyId: latestStrategyId,
          revision: st.revision ?? 0,
          ceoIntent: st.ceoIntent ?? '',
          revenueYenByYear: revenueYenByYear(st.financePL as RevenueRow[] | undefined),
          stage1IssueTitles: ((st.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? ''),
          departments: operationDepartments,
        });
        if (instruction) {
          if (instruction.kind !== 'clarify') {
            const required = instruction.kind === 'proposal' ? proposalRequiredRole(instruction.proposal) : 'manager';
            if (!roleMeetsRequirement(useUserStore.getState().role ?? null, required)) {
              updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: OPERATION_ROLE_DENIED }]);
              return true;
            }
          }
          if (instruction.kind === 'clarify') {
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: instruction.message }]);
          } else if (instruction.kind === 'command') {
            useStage3CommandStore.getState().setPendingDepartmentName(instruction.departmentName);
            if (window.location.pathname !== '/cascade') router.push('/cascade');
            updateCeoChatMessages(ticket, (msgs) => [
              ...msgs,
              { role: 'assistant', content: `「${instruction.departmentName}」の戦略書を、6つの問いの回答を反映して再生成します。完了すると、STAGE3の画面に新しい版が表示されます。` },
            ]);
          } else if (isDirectProposal(instruction.proposal)) {
            const applied = await applyDirectProposal(instruction.proposal);
            if (applied.ok && window.location.pathname !== instruction.proposal.pathname) router.push(instruction.proposal.pathname);
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: applied.message }]);
          } else {
            useOperationProposalStore.getState().setPending(instruction.proposal);
            if (window.location.pathname !== instruction.proposal.pathname) router.push(instruction.proposal.pathname);
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: proposalIntroText(instruction.proposal) }]);
          }
          return true;
        }
      }

      if (isAttachmentRequest(trimmed)) {
        const attached = attachedDocumentsRef.current;
        if (latestStrategyId && requestCompanyId && attached?.companyId === requestCompanyId) {
          await requestDocumentFromChat({ ticket, files: attached.files, companyId: requestCompanyId, strategyId: latestStrategyId, signal: controller.signal, isStale });
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '取り込み用ファイルが選択されていません。AI経営コンサルタントの入力欄からファイルを選択してください。' }]);
        }
        return true;
      }

      if (isAutofillRequest(trimmed)) {
        if (latestStrategyId && requestCompanyId) {
          await requestAutofillFromChat({ ticket, text: trimmed, companyId: requestCompanyId, strategyId: latestStrategyId, signal: controller.signal, isStale });
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '戦略データを読み込み中です…少々お待ちください。' }]);
        }
        return true;
      }

      const publicName = publicProfileQuery(trimmed);
      if (publicName) {
        if (latestStrategyId && requestCompanyId) {
          await requestPublicProfileFromChat({ ticket, name: publicName, companyId: requestCompanyId, strategyId: latestStrategyId, signal: controller.signal, isStale });
        } else {
          updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: '戦略データを読み込み中です…少々お待ちください。' }]);
        }
        return true;
      }

      const screenId = screenIdForPathname(pathname ?? '');
      const activeTopicId = screenId === 'org-shared' && typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('topicId')
        : null;
      const consult = consultPayloadFor(useConsultFocusStore.getState().entries, pathname ?? '', latestStrategyId ?? null);

      const declinedKeys = declinedProposalKeysOf(current, execKey);
      const isAdminNow = roleMeetsRequirement(useUserStore.getState().role ?? null, 'admin');

      const doAsk = async () => {
        // ★ Sprint 3A': meta を付与する場合と付与しない場合に対応
        const payload: any = {
          userId: user!.id,
          strategyId: latestStrategyId,
          companyId: requestCompanyId,
          ...(declinedKeys.length > 0 ? { declinedProposalKeys: declinedKeys } : {}),
          ...(openMessage ? { proposalOpen: true } : {}),
          ...(isAdminNow
            ? {
                stage2Context,
              }
            : {}),
          ...(screenId ? { screen: { screenId } } : {}),
          ...(activeTopicId && /^[0-9a-f-]{36}$/i.test(activeTopicId) ? { topicId: activeTopicId } : {}),
          ...(consult ? { consult } : {}),
          conversationProjectId: conversationProjectIdOf(current, requestCompanyId, latestStrategyId) ?? undefined,
          ...(execKey && selNow && selNow.strategyId === latestStrategyId
            ? { execution: { companyId: selNow.companyId, strategyId: selNow.strategyId, departmentId: selNow.departmentId, projectId: selNow.projectId } }
            : {}),
          messages: [...askHistoryOfThread(current, execKey), userMsg],
        };
        if (overrideMeta) {
          payload.meta = overrideMeta;  // AI診断時のみ meta を付与
        }

        const res = await aiFetch({ kind: 'ceo.chat', label: '回答を考えています…' }, '/api/ask-ceo-agent', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          credentials: 'include',
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const raw = await res.text();
        return { ok: res.ok, status: res.status, raw };
      };

      let r = await doAsk();

      if (!r.ok) {
        if (process.env.NODE_ENV !== 'production') {
          console.error('ask-ceo-agent failed:', r.status);
        }
        throw new AskFailureError({ kind: 'http', status: r.status, rateLimit: r.status === 429 ? rateLimitReasonOf(r.raw) : null });
      }

      let data: AskResp | null = null;
      try { data = r.raw ? (JSON.parse(r.raw) as AskResp) : null; } catch { data = null; }

      const content =
        (data?.content && String(data.content)) ||
        (data?.reply?.content && String(data.reply?.content)) ||
        '（応答の取得に失敗しました）';

      // 会社が切り替わった後の応答は別会社の会話に混ぜない
      if (isStale()) return true;

      // ← 先に送信フラグを落としてからメッセージを追加（UI固着防止）
      setCeoChatPending(ticket, false);
      const reviewTargets = parseReviewTargets(data?.reviewTargets);
      const discussedRaw = data?.discussedTarget as { projectId?: unknown; title?: unknown; departmentName?: unknown } | undefined;
      const discussedTarget = typeof discussedRaw?.projectId === 'string' && typeof discussedRaw?.title === 'string' && typeof discussedRaw?.departmentName === 'string'
        ? { projectId: discussedRaw.projectId, title: discussedRaw.title, departmentName: discussedRaw.departmentName }
        : null;
      const operationProposal =
        requestCompanyId && latestStrategyId && user?.id
          ? newChatProposal(
              data?.operationProposal?.op,
              { userId: user.id, companyId: requestCompanyId, strategyId: latestStrategyId },
              useStrategyStore.getState(),
              useUserStore.getState().role ?? null,
              Date.now(),
            )
          : undefined;
      updateCeoChatMessages(ticket, (msgs) => [
        ...msgs,
        {
          role: 'assistant',
          content,
          answered: true,
          ...(reviewTargets.length > 0 ? { reviewTargets } : {}),
          ...(discussedTarget && requestCompanyId && latestStrategyId ? { discussedTarget: { ...discussedTarget, companyId: requestCompanyId, strategyId: latestStrategyId } } : {}),
          ...(execKey ? { consultKey: execKey } : {}),
          ...(operationProposal ? { operationProposal } : {}),
        },
      ]);

      // モデルが特定した入力は、依頼時の対象と照合してから差分を表示する。
      const stage2Op = parseStage2Candidate(data?.stage2Operation, stage2Context);
      if (stage2Op && requestCompanyId && latestStrategyId) {
        if (isSavedStage2Op(stage2Op)) {
          presentStage2Input(stage2Op, false);
        } else if (useUserStore.getState().role !== 'admin') {
          replyToOperation('この操作は管理者が行えます。内容は管理者に依頼してください。');
        } else if (stage2Op.kind !== 'target.remove') {
          const applied = await applyStage2Op(stage2Op);
          if (applied.ok && window.location.pathname !== '/stage2') router.push('/stage2');
          replyToOperation(applied.message);
        }
      }

      const candidate = parseOperationCandidate(data?.operationCandidate);
      if (candidate && requestCompanyId && latestStrategyId) {
        const role = useUserStore.getState().role ?? null;
        if (role !== 'admin' && role !== 'manager') {
          updateCeoChatMessages(ticket, (msgs) => [
            ...msgs,
            { role: 'assistant', content: '経営課題の追加は、管理者・管理職が行えます。内容は、この会話を共有して依頼してください。' },
          ]);
        } else {
          const st = useStrategyStore.getState();
          const issueInstruction = issueProposalOf(candidate.title, candidate.description, {
            companyId: requestCompanyId,
            strategyId: latestStrategyId,
            ceoIntent: st.ceoIntent ?? '',
            revenueYenByYear: revenueYenByYear(st.financePL as RevenueRow[] | undefined),
            stage1IssueTitles: ((st.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? ''),
          });
          if (issueInstruction.kind === 'proposal') {
            const applied = await applyDirectProposal(issueInstruction.proposal);
            if (applied.ok && window.location.pathname !== issueInstruction.proposal.pathname) router.push(issueInstruction.proposal.pathname);
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: applied.message }]);
          } else {
            updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'assistant', content: issueInstruction.message }]);
          }
        }
      }
      return true;
    } catch (e) {
      // 会社切替による abort は通信エラーとして表示しない
      if (isStale()) return true;
      const failure = classifyAskError(e);
      console.error('[CEOChatPanel] SEND_ERROR', { failure_kind: failure.kind });
      updateCeoChatMessages(ticket, (msgs) => [
        ...msgs,
        { role: 'assistant', content: describeAskFailure(failure) },
      ]);
    } finally {
      window.clearTimeout(timeoutId);
      if (askAbortRef.current === controller) askAbortRef.current = null;
      // 切替後の別リクエストが使っている送信状態・入力欄には触らない
      if (!isStale()) {
        setCeoChatPending(ticket, false);
        // AIへの送信を見送った時に、ユーザーの入力途中の下書きを消さない
        if (!keepDraft) {
          setInput((prev) => (prev.trim() === trimmed ? '' : prev));
        }
      }
      autoResize();
    }
    return true;
  }, [ownerKey, userOK, strategyOK, user?.id, shouldWaitForRestore, autoResize, router, pathname]);

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const onSubmit = () => { if (input.trim()) void send(input); };

  // ★ Sprint 3A': Shift+Enter で AI診断送信
  const attachDocuments = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0 || useCeoChatStore.getState().pending) return;
    const strategyIdNow = useStrategyStore.getState().strategyId;
    const requestCompanyId = activeCompanyIdRef.current;
    if (!strategyIdNow || !requestCompanyId) {
      setNotice('戦略データを読み込み中です…少々お待ちください。');
      return;
    }
    attachedDocumentsRef.current = { companyId: requestCompanyId, files };
    const ticket = openCeoChatRequest(ownerKey);
    const isStale = () => activeCompanyIdRef.current !== requestCompanyId || (ticket !== null && !isCeoChatRequestCurrent(ticket));
    const controller = new AbortController();
    askAbortRef.current = controller;
    setCeoChatPending(ticket, true);
    updateCeoChatMessages(ticket, (msgs) => [...msgs, { role: 'user', content: `資料を添付：${files.map((f) => f.name).join('、')}` }]);
    try {
      await requestDocumentFromChat({ ticket, files, companyId: requestCompanyId, strategyId: strategyIdNow, signal: controller.signal, isStale });
    } finally {
      if (askAbortRef.current === controller) askAbortRef.current = null;
      if (!isStale()) setCeoChatPending(ticket, false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Mac/Windows の日本語IME入力中は送信しない
    if (e.nativeEvent.isComposing) return;
    if ((e.nativeEvent as any).keyCode === 229) return;

    if (e.key === 'Enter') {
      if (e.shiftKey) {
        // Shift+Enter: AI診断送信（facilitator + insights='stage1'）
        e.preventDefault();
        const diagnosticMeta = {
          mode: 'facilitator',
          output: 'text',
          stage: 'strategy',
          insights: 'stage1'
        };
        const diagnosticMsg =
          '（AI診断）現在の入力状況を要約し、企業価値に効いていない点があれば根拠付きで指摘し、次にやるべき最小アクションを最大3つ提案してください。提案は"どこを触るか"が分かるように書いてください。';
        void send(diagnosticMsg, diagnosticMeta);
      } else {
        // Enter: 従来通り送信（meta無し）
        e.preventDefault();
        onSubmit();
      }
    }
  };

  /** ====== 自律伴走（積極支援モード。管理者は既定ON。案内は決定的に判定し、節目の経営助言と点検だけAIが作る） ====== */
  const companionAvailable = !isCompanionKilled(process.env.NEXT_PUBLIC_CEO_COMPANION_DISABLED);
  const [companionOn, setCompanionOn] = useState(false);
  const [progressCard, setProgressCard] = useState<CompanionAction | null>(null);
  const [adviceCard, setAdviceCard] = useState<CompanionAction | null>(null);
  const [outreachCard, setOutreachCard] = useState<CompanionAction | null>(null);
  const [riskCard, setRiskCard] = useState<{ card: CompanionAction; serious: boolean } | null>(null);
  /* 提案が画面に出たら、まだ利用者が話し始めていない間は、定型の挨拶を画面上で隠す（履歴には残す） */
  const [proactiveOpened, setProactiveOpened] = useState(false);
  const [companionTick, setCompanionTick] = useState(0);
  const shownCompanionKeyRef = useRef<string | null>(null);
  const recordedCompanionKeyRef = useRef<string | null>(null);
  const adviceKeyRef = useRef<string | null>(null);
  const adviceInFlightRef = useRef<boolean>(false);
  const riskKeyRef = useRef<string | null>(null);
  const companionStores = useMemo<CompanionStores | null>(
    () => (typeof window === 'undefined' ? null : { local: window.localStorage, session: window.sessionStorage }),
    [],
  );
  /* 画面左下の保存状態と同じ判定（財務計画の未保存も含む）。案内は未保存の編集中に出さない */
  const cDirty = useStrategyStore((s: StrategyState) => saveStatusTypeOf(s) === 'dirty');
  /* 相談の送信中・入力中・未保存の編集中は、能動的な案内で作業を妨げない（終わってから表示する） */
  const proactiveBusy = sending || input.trim().length > 0 || cDirty;
  const companionCard = proactiveBusy ? null : pickCompanionCard({ risk: riskCard, advice: adviceCard, progress: progressCard, outreach: outreachCard });
  const cLoaded = useStrategyStore((s: StrategyState) => s.loaded);
  const cLoadError = useStrategyStore((s: StrategyState) => (s as any).__lastServerError);
  const cCompanyName = useStrategyStore((s: StrategyState) => s.companyName);
  const cFinancePL = useStrategyStore((s: StrategyState) => s.financePL);
  const cIssues = useStrategyStore((s: StrategyState) => s.stage1Issues);
  const cAnswers = useStrategyStore((s: StrategyState) => s.answers12);
  const cFinalStory = useStrategyStore((s: StrategyState) => s.finalStory);
  const cFinalStoryDraft = useStrategyStore((s: StrategyState) => s.finalStoryDraft);
  const cFinalStoryEdited = useStrategyStore((s: StrategyState) => s.finalStoryEdited);
  const cFinalStoryFinal = useStrategyStore((s: StrategyState) => s.finalStoryFinal);
  const cBridge = useStrategyStore((s: StrategyState) => (s as any).stage3_strategy_bridge);
  const cDepartments = useStrategyStore((s: StrategyState) => s.departments);
  const storeVersion = useStrategyStore((s: StrategyState) => s.version ?? 0);
  const userRole = useUserStore((s) => s.role);
  const userDepartmentId = useUserStore((s) => s.departmentId);
  const companyConsultingAllowed = canLeadCompanyConsulting(userRole);
  const personalCompanionAllowed = canUsePersonalCompanion(userRole);
  const companionDefaultOn = personalCompanionAllowed;

  const [progressFacts, setProgressFacts] = useState<{ key: string; facts: ProgressFacts } | null>(null);
  const [progressRefresh, setProgressRefresh] = useState(0);
  const progressRequestSeqRef = useRef(0);
  const progressFactsKey = companyId && strategyId ? `${companyId}:${strategyId}` : null;
  const progressFactsForScope = progressFacts && progressFacts.key === progressFactsKey ? progressFacts.facts : null;

  const companionSnapshot = useMemo(
    () =>
      buildCompanionSnapshot({
        progress: progressFactsForScope,
        restoreReady,
        loaded: Boolean(cLoaded),
        fetching: Boolean(isFetchingFromServer),
        hasLoadError: Boolean(cLoadError),
        storeCompanyId: storeCompanyId ?? null,
        strategyId: strategyId ?? null,
        dirty: Boolean(cDirty),
        currentPath: pathname ?? '',
        companyName: cCompanyName,
        financePL: cFinancePL,
        stage1Issues: cIssues,
        answers12: cAnswers,
        finalStory: cFinalStory,
        finalStoryDraft: cFinalStoryDraft,
        finalStoryEdited: cFinalStoryEdited,
        finalStoryFinal: cFinalStoryFinal,
        departments: cDepartments,
        userId: user?.id ?? null,
        userCompanyId: companyId ?? null,
        role: userRole,
      }),
    [
      restoreReady, cLoaded, isFetchingFromServer, cLoadError, storeCompanyId, strategyId, cDirty, pathname,
      cCompanyName, cFinancePL, cIssues, cAnswers, cFinalStory, cFinalStoryDraft, cFinalStoryEdited,
      cFinalStoryFinal, cDepartments, user?.id, companyId, userRole, progressFactsForScope,
    ],
  );

  const companionProgress = useMemo<CompanionAction | null>(() => {
    if (!companionAvailable || !companionOn || !companyConsultingAllowed) return null;
    return judgeCompanion(companionSnapshot);
  }, [companionAvailable, companionOn, companyConsultingAllowed, companionSnapshot]);
  const progressKey = companionProgress?.key ?? null;

  const companionMilestone = useMemo(() => {
    if (!companionAvailable || !companionOn || !companyConsultingAllowed) return null;
    return detectMilestone(companionSnapshot, {
      issues: fingerprint(cIssues),
      finalStory: fingerprint(cFinalStoryFinal ?? cFinalStory),
      bridge: fingerprint(cBridge),
    });
  }, [companionAvailable, companionOn, companyConsultingAllowed, companionSnapshot, cIssues, cFinalStoryFinal, cFinalStory, cBridge]);
  const milestoneKey = companionMilestone?.key ?? null;

  // 設定の読み込み（積極支援モードは管理者の既定ON。利用者が明示的に選んだ設定は維持）
  useEffect(() => {
    if (!companionAvailable || !user?.id || !companionStores) {
      setCompanionOn(false);
      return;
    }
    setCompanionOn(readCompanionPref(companionStores.local, user.id, companionDefaultOn));
  }, [companionAvailable, user?.id, companionStores, companionDefaultOn]);

  // 保存・確定・採用・開始の完了時に、保存済みの進行状態を読み直す
  useEffect(() => {
    const onChanged = () => setProgressRefresh((n) => n + 1);
    window.addEventListener(COMPANION_PROGRESS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(COMPANION_PROGRESS_CHANGED_EVENT, onChanged);
  }, []);

  // 進行状態は、初期検証の管理者が保存済みの時だけ読む。読めなかった・条件外になった時は古い結果を残さない
  useEffect(() => {
    const seq = ++progressRequestSeqRef.current;
    if (!companionAvailable || !companionOn || !companyConsultingAllowed || !companionSnapshot.ready || companionSnapshot.dirty || !user?.id || !companyId || !strategyId) {
      setProgressFacts(null);
      return;
    }
    const requestedKey = `${companyId}:${strategyId}`;
    setProgressFacts(null);
    void requestProgressFacts({
      companyId,
      strategyId,
      getAccessToken: async () => {
        const { data } = await supabase.auth.getSession();
        return data?.session?.access_token ?? null;
      },
    }).then((facts) => {
      if (seq !== progressRequestSeqRef.current) return;
      setProgressFacts(facts ? { key: requestedKey, facts } : null);
    });
  }, [companionAvailable, companionOn, companyConsultingAllowed, companionSnapshot.ready, companionSnapshot.dirty, user?.id, companyId, strategyId, cDepartments, pathname, progressRefresh]);

  // 会社が切り替わったら、表示中の案内と助言の状態を消す（会社をまたいで残さない）
  useEffect(() => {
    shownCompanionKeyRef.current = null;
    recordedCompanionKeyRef.current = null;
    adviceKeyRef.current = null;
    riskKeyRef.current = null;
    riskResultRef.current = null;
    riskShownKeyRef.current = null;
    setProgressCard(null);
    setAdviceCard(null);
    setRiskCard(null);
  }, [companyId, user?.id, strategyId, userRole]);

  // 進行・操作の案内（画面遷移・保存状態の変化でも判断し直す。表示する1枚は pickCompanionCard が決める）
  useEffect(() => {
    if (!companionProgress || !companionStores || !user?.id || !companyId) {
      shownCompanionKeyRef.current = null;
      recordedCompanionKeyRef.current = null;
      setProgressCard(null);
      return;
    }
    // 節目の助言がこれから出る場面では、進行の案内を先に見せない（助言を閉じた後に、次の一歩として出す）
    if (!adviceCard && companionMilestone && canRequestAdvice(companionStores, user.id, companyId, companionMilestone.key, Date.now())) return;
    if (shownCompanionKeyRef.current === companionProgress.key) return;
    // 既に表示の枠に入っている案内は、表示された時点で記録済みなので、判定し直して外さない
    if (progressCard?.key === companionProgress.key) {
      shownCompanionKeyRef.current = companionProgress.key;
      return;
    }
    const progressCandidate: ProactiveCandidate = { key: companionProgress.key, kind: 'progress', state: companionProgress.key.split(':')[0] };
    if (!mayShowProactive(readPacing(companionStores, user.id, companyId), progressCandidate, Date.now())) {
      shownCompanionKeyRef.current = null;
      setProgressCard(null);
      return;
    }
    recordedCompanionKeyRef.current = null;
    shownCompanionKeyRef.current = companionProgress.key;
    setProgressCard(companionProgress);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressKey, user?.id, companyId, pathname, companionTick, adviceCard?.key]);

  // 同じ案内の中で文言が変わったら（論点数など）、表示中のカードも更新する
  useEffect(() => {
    if (!companionProgress) return;
    setProgressCard((prev) => (prev && prev.key === companionProgress.key ? companionProgress : prev));
  }, [companionProgress]);

  // 節目が変わった・消えた時は、前の節目の助言を残さない
  useEffect(() => {
    setAdviceCard((prev) => (prev && prev.key === milestoneKey ? prev : null));
  }, [milestoneKey]);

  // 節目の経営助言（保存済みの内容について、節目ごとに一度だけAIへ依頼する）
  useEffect(() => {
    if (!companionMilestone || !companionStores || !user?.id || !companyId || !strategyId) return;
    if (proactiveBusy) return;
    const key = companionMilestone.key;
    if (adviceKeyRef.current === key || adviceInFlightRef.current) return;
    const savedText = readAdviceText(companionStores.session, user.id, companyId, key);
    if (savedText) {
      if (!mayShowProactive(readPacing(companionStores, user.id, companyId), { key, kind: 'advice', state: null }, Date.now())) return;
      adviceKeyRef.current = key;
      shownCompanionKeyRef.current = null;
      setAdviceCard({
        kind: 'advice', key, title: MILESTONE_LABEL[companionMilestone.milestone] + '：AIの助言', message: '', href: '', linkLabel: '',
        canEdit: true, steps: [], body: savedText, status: 'ready',
      });
      return;
    }
    const now = Date.now();
    if (!canRequestAdvice(companionStores, user.id, companyId, key, now)) return;
    const adviceCandidate: ProactiveCandidate = { key, kind: 'advice', state: null };
    if (!mayShowProactive(readPacing(companionStores, user.id, companyId), adviceCandidate, now)) return;
    recordAdviceRequested(companionStores, user.id, companyId, key, now);

    const milestone = companionMilestone.milestone;
    const requestedCompany = companyId;
    const requestedStrategy = strategyId;
    const requestedUser = user.id;
    adviceKeyRef.current = key;
    adviceInFlightRef.current = true;
    shownCompanionKeyRef.current = null;
    const base: CompanionAction = {
      kind: 'advice',
      key,
      title: MILESTONE_LABEL[milestone] + '：AIの助言',
      message: '',
      href: '',
      linkLabel: '',
      canEdit: true,
      steps: [],
      status: 'loading',
    };
    setAdviceCard(base);
    void requestMilestoneAdvice({
      milestone,
      userId: requestedUser,
      companyId: requestedCompany,
      strategyId: requestedStrategy,
      getAccessToken: async () => {
        const { data } = await supabase.auth.getSession();
        return data?.session?.access_token ?? null;
      },
    }).then((text) => {
      adviceInFlightRef.current = false;
      if (adviceKeyRef.current !== key) return;
      if (activeCompanyIdRef.current !== requestedCompany || useUserStore.getState().user?.id !== requestedUser || !canLeadCompanyConsulting(useUserStore.getState().role) || useStrategyStore.getState().strategyId !== requestedStrategy) {
        adviceKeyRef.current = null;
        return;
      }
      if (!text) {
        setAdviceCard(null);
        return;
      }
      if (companionStores) writeAdviceText(companionStores.session, requestedUser, requestedCompany, key, text);
      setAdviceCard({ ...base, body: text, status: 'ready' });
      recordProactiveShown(companionStores, requestedUser, requestedCompany, adviceCandidate, Date.now());
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [milestoneKey, companionStores, user?.id, companyId, strategyId, proactiveBusy]);

  // 経営点検：会社ごとに1日1回、保存済みの事実を点検する。重大なリスク（資金不足・目標未達）は進行の案内より優先し、
  // それ以外は進行の案内が無い時だけ出す。事実が無ければAIは呼ばない。
  const riskEligible =
    companionAvailable && companionOn && personalCompanionAllowed && companionSnapshot.ready && !companionSnapshot.dirty && Boolean(user?.id && companyId && strategyId);
  const progressKeyRef = useRef<string | null>(null);
  progressKeyRef.current = progressKey;
  const riskResultRef = useRef<({ key: string } & StoredRisk) | null>(null);
  const riskShownKeyRef = useRef<string | null>(null);

  const riskCardOf = (key: string, r: StoredRisk): CompanionAction => {
    const scoped = r.aiState === 'SCOPE_LIMITED';
    return {
    kind: 'advice',
    key,
    title: scoped
      ? '担当の範囲の点検：確認できた事実'
      : r.status === 'ISSUES' && r.aiState !== 'GENERATED' && r.aiState !== 'REUSED' ? '経営点検（STAGE5・6）：事実の確認' : STATUS_TITLE[r.status],
    message: '',
    href: '',
    linkLabel: '',
    canEdit: true,
    steps: [],
    body: r.body,
    status: 'ready',
    summary: scoped ? `${r.summary ?? r.body}\n\n担当のお仕事で気になる点を、一緒に整理しましょうか？` : r.summary ?? r.body,
    consultLabel: scoped ? '担当の件を一緒に考える' : undefined,
    detail: r.detail,
    checkedLabel: r.checkedLabel,
    };
  };

  const riskCandidateOf = (r: { key: string; serious: boolean; factsKey?: string }): ProactiveCandidate => ({
    key: `RISKFACTS:${r.factsKey ?? r.key}`,
    kind: 'risk',
    state: r.factsKey ?? null,
    serious: r.serious,
  });

  const showRiskIfDue = () => {
    const r = riskResultRef.current;
    if (!r || riskShownKeyRef.current === r.key) return;
    if (!r.serious && progressKeyRef.current) return;
    if (!companionStores || !user?.id || !companyId) return;
    if (!mayShowProactive(readPacing(companionStores, user.id, companyId), riskCandidateOf(r), Date.now())) return;
    riskShownKeyRef.current = r.key;
    shownCompanionKeyRef.current = null;
    setRiskCard({ card: riskCardOf(r.key, r), serious: r.serious });
  };

  /** 点検を依頼し、結果を保存する。refresh のときは、表示中の案内だけを更新する（失敗時は前の結果を残す） */
  const requestRiskFor = (key: string, requestedCompany: string, requestedUser: string, requestedStrategy: string, refresh: boolean) => {
    if (!companionStores) return;
    void requestRiskReview({
      companyId: requestedCompany,
      strategyId: requestedStrategy,
      getAccessToken: async () => {
        const { data } = await supabase.auth.getSession();
        return data?.session?.access_token ?? null;
      },
    }).then((result) => {
      if (!result || activeCompanyIdRef.current !== requestedCompany || useUserStore.getState().user?.id !== requestedUser || !canUsePersonalCompanion(useUserStore.getState().role) || useStrategyStore.getState().strategyId !== requestedStrategy || riskKeyRef.current !== key) {
        if (riskKeyRef.current === key) riskKeyRef.current = null;
        return;
      }
      if (refresh && result.status === 'FAILED') return;
      const view = riskReviewView(result);
      const stored: StoredRisk = {
        status: result.status,
        serious: result.serious,
        body: view.body,
        aiState: result.aiState ?? 'FAILED',
        summary: view.summary,
        detail: view.detail ?? undefined,
        checkedLabel: view.checkedLabel ?? undefined,
        factsKey: factsFingerprint(result.facts),
      };
      writeAdviceText(companionStores.session, requestedUser, requestedCompany, key, encodeRiskStored(stored));
      if (riskKeyRef.current !== key) return;
      riskResultRef.current = { key, ...stored };
      if (refresh && riskShownKeyRef.current === key) {
        setRiskCard({ card: riskCardOf(key, stored), serious: stored.serious });
        return;
      }
      showRiskIfDue();
    });
  };

  const refreshRisk = () => {
    const r = riskResultRef.current;
    if (!r || !companionStores || !user?.id || !companyId || !strategyId) return;
    requestRiskFor(r.key, companyId, user.id, strategyId, true);
  };

  // 保存内容が変わった（点検の対象が編集・保存・進行の更新された）時は、前の点検結果を残さない
  useEffect(() => {
    if (riskEligible) return;
    riskKeyRef.current = null;
    riskResultRef.current = null;
    riskShownKeyRef.current = null;
    setRiskCard(null);
  }, [riskEligible]);

  useEffect(() => {
    if (!riskEligible || proactiveBusy || !companionStores || !user?.id || !companyId || !strategyId) return;
    const requestedCompany = companyId;
    const requestedUser = user.id;
    const requestedStrategy = strategyId;
    // 連続した保存は、最後の状態を一度だけ点検する（途中の状態で点検を重ねない）
    const timer = window.setTimeout(() => {
      const key = `RISK:${requestedCompany}:${requestedStrategy}:${jstDayKey(Date.now())}:${storeVersion}-${progressRefresh}`;
      if (riskKeyRef.current === key) return;
      riskKeyRef.current = key;
      riskResultRef.current = null;
      riskShownKeyRef.current = null;
      setRiskCard(null);

      const saved = decodeRiskStored(readAdviceText(companionStores.session, requestedUser, requestedCompany, key));
      if (saved) {
        riskResultRef.current = { key, ...saved };
        showRiskIfDue();
        if (saved.aiState === 'IN_PROGRESS') requestRiskFor(key, requestedCompany, requestedUser, requestedStrategy, true);
        return;
      }
      requestRiskFor(key, requestedCompany, requestedUser, requestedStrategy, false);
    }, RISK_CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riskEligible, proactiveBusy, companionStores, user?.id, companyId, strategyId, storeVersion, progressRefresh]);

  // 進行の案内の有無が変わった時は、表示する1枚を判断し直す（重大でない点検は進行の案内に譲る）
  useEffect(() => {
    showRiskIfDue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressKey]);

  // 担当プロジェクトが無い一般社員への初回の申し出。所属部門と個人プロフィールに限って踏まえ、同じ内容は繰り返さない
  const ownsProject = (cDepartments ?? []).some((d) => (d.projects ?? []).some((p) => p.ownerUserId === user?.id));
  const outreachEligible = companionAvailable && companionOn && userRole === 'member' && cLoaded && Boolean(user?.id && companyId) && !ownsProject;
  const outreachDeptName = userDepartmentId
    ? (cDepartments ?? []).find((d) => String(d.id) === String(userDepartmentId))?.name ?? null
    : null;
  useEffect(() => {
    setOutreachCard(null);
    if (!outreachEligible || !companionStores || !user?.id || !companyId) return;
    const userId = user.id;
    const company = companyId;
    let cancelled = false;
    void fetchPersonalProfile(company)
      .catch(() => null)
      .then((profile) => {
        if (cancelled) return;
        const input = {
          companyId: company,
          userId,
          departmentName: outreachDeptName,
          positionLabel: profile ? POSITION_LABELS[profile.positionCategory] : null,
        };
        const key = outreachKeyOf(input);
        if (readOutreachShown(companionStores.local, userId, company) === key) return;
        if (!mayShowProactive(readPacing(companionStores, userId, company), { key, kind: 'advice', state: null }, Date.now())) return;
        setOutreachCard(outreachCardOf(input));
      });
    return () => {
      cancelled = true;
    };
  }, [outreachEligible, companionStores, user?.id, companyId, outreachDeptName]);

  /** 画面に見えた案内を記録する（以後、同じ内容は状況が変わるまで出さない） */
  const recordCompanionVisible = () => {
    if (!companionCard || !companionStores || !user?.id || !companyId) return;
    if (recordedCompanionKeyRef.current === companionCard.key) return;
    recordedCompanionKeyRef.current = companionCard.key;
    const now = Date.now();
    if (companionCard.key.startsWith('OUTREACH:')) {
      recordProactiveShown(companionStores, user.id, companyId, { key: companionCard.key, kind: 'advice', state: null }, now);
      recordOutreachShown(companionStores.local, user.id, companyId, companionCard.key);
    } else if (companionCard.kind === 'progress') {
      recordProactiveShown(companionStores, user.id, companyId, { key: companionCard.key, kind: 'progress', state: companionCard.key.split(':')[0] }, now);
    } else if (companionCard.key.startsWith('RISK:') && riskResultRef.current) {
      recordProactiveShown(companionStores, user.id, companyId, riskCandidateOf(riskResultRef.current), now);
    }
  };
  /** 表示中の1枚だけを閉じる。経営点検・節目の助言・進行の案内は、それぞれの枠から外す */
  const dismissCompanion = () => {
    if (companionCard && companionStores && user?.id && companyId) {
      const dismissedKey = companionCard.key.startsWith('RISK:') && riskResultRef.current ? riskCandidateOf(riskResultRef.current).key : companionCard.key;
      recordDismissed(companionStores, user.id, companyId, dismissedKey, Date.now());
    }
    shownCompanionKeyRef.current = null;
    if (companionCard?.key.startsWith('OUTREACH:')) {
      setOutreachCard(null);
    } else if (companionCard?.key.startsWith('RISK:')) {
      setRiskCard(null);
    } else if (companionCard?.kind === 'advice') {
      setAdviceCard(null);
    } else {
      setProgressCard(null);
    }
    setCompanionTick((n) => n + 1);
  };
  const dismissAllCompanion = () => {
    shownCompanionKeyRef.current = null;
    setProgressCard(null);
    setOutreachCard(null);
    setAdviceCard(null);
    setRiskCard(null);
    setCompanionTick((n) => n + 1);
  };
  const askCompanion = (question: string) => {
    dismissCompanion();
    void send(question);
  };
  const toggleCompanion = () => {
    if (!user?.id || !companionStores) return;
    const next = !companionOn;
    writeCompanionPref(companionStores.local, user.id, next);
    setCompanionOn(next);
    if (!next) {
      adviceKeyRef.current = null;
      riskKeyRef.current = null;
      riskResultRef.current = null;
      riskShownKeyRef.current = null;
      progressRequestSeqRef.current += 1;
      setProgressFacts(null);
      dismissAllCompanion();
    }
  };

  // ====== 見た目 ======
  const rootCls = embedded
    ? ['w-full h-full','flex flex-col','bg-transparent','min-w-0 overflow-hidden','[&_*]:max-w-full'].join(' ')
    : ['hidden md:flex','w-[380px] h-full flex-col','border-l bg-white/70 backdrop-blur'].join(' ');

  return (
    <div className={rootCls} data-embedded={embedded ? 'true' : 'false'}>
      <header ref={headerRef} className="shrink-0 bg-bluegray-mist px-5 pt-5 pb-3 border-b">
        <div className="flex items-start justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="ceo-voice-aura shrink-0" data-voice-state={voice.status}>
              <AbstractCoachAvatar size={headerAvatarSize} frozen={avatarFrozen} status={avatarStatus} />
            </div>
            <div className="leading-tight min-w-0 break-words">
              <div className="text-[length:clamp(18px,calc(var(--right-w,480px)*0.05),24px)] font-bold tracking-[-0.01em] text-[#172C43]">AI経営コンサルタント</div>
              <div className="mt-0.5 text-[14px] font-normal text-[#64748B]">あなたの挑戦と成長を支える戦略パートナー</div>
              {aiTask && <div role="status" className="mt-1 text-[12px] font-medium text-accent-ink">{aiTask.label}</div>}
            </div>
          </div>
          {ctxUpdated && (
            <span className="rounded-full bg-success-soft px-2 py-[2px] text-[10px] font-semibold text-success mt-1">
              コンテキスト更新
            </span>
          )}
        </div>
      </header>

      {companionAvailable && user?.id ? (
        <div className="shrink-0 px-5 pt-2">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={toggleCompanion}
              aria-pressed={companionOn}
              className="text-[11px] text-zinc-500 hover:text-zinc-800"
            >
              {companionOn ? '積極支援モード（オン）' : '相談対応モード（オフ）'}
            </button>
          </div>
          {companionCard ? (
            <div
              className="mt-2 max-h-[min(40vh,22rem)] overflow-y-auto overscroll-contain pr-1"
              data-testid="companion-card-scroll"
            >
              <CEOChatCompanionCard
                action={companionCard}
                onDismiss={() => dismissCompanion()}
                onAsk={askCompanion}
                askDisabled={sending}
                onVisible={() => {
                  setProactiveOpened(true);
                  recordCompanionVisible();
                }}
                onRefresh={companionCard.key.startsWith('RISK:') ? refreshRisk : undefined}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-3" aria-live="polite">
        {messages.filter((m) => !(proactiveOpened && !messages.some((x) => x.role === 'user') && greetingBubble(m))).map((m, i) => (
          <div key={i}
            className={[
              'flex max-w-[92%] flex-col gap-1',
              m.role === 'user' ? 'ml-auto items-end' : 'mr-auto items-start',
            ].join(' ')}
          >
            <span className="px-1 text-[11px] font-medium text-zinc-500">{m.role === 'user' ? 'あなた' : 'AI経営コンサルタント'}</span>
            <div
              className={[
                'rounded-2xl px-4 text-[15px]',
                greetingBubble(m) ? 'py-2.5 leading-normal' : 'py-3 leading-7',
                m.role === 'user'
                  ? 'whitespace-pre-wrap bg-bluegray-light/50 text-zinc-900'
                  : greetingBubble(m)
                    ? 'border border-zinc-200 bg-white text-zinc-900 shadow-sm [&_li]:my-1 [&_ol]:my-2 [&_p]:my-0 [&_p]:leading-normal [&_p+p]:mt-1 [&_ul]:my-2'
                    : 'border border-zinc-200 bg-white text-zinc-900 shadow-sm [&_li]:my-1 [&_ol]:my-2 [&_p+p]:mt-3 [&_ul]:my-2',
              ].join(' ')}
            >
            {m.role === 'user' ? m.content : <CEOChatMarkdown content={m.content} />}
            {m.role === 'assistant' && m.reviewTargets && (
              <CEOChatReviewTargets targets={m.reviewTargets} currentStrategyId={strategyId} />
            )}
            {m.role === 'assistant' &&
            m.answered &&
            i > 0 &&
            messages[i - 1].role === 'user' &&
            (pathname ?? '') === '/stage2' &&
            userRole === 'admin' &&
            companyId &&
            strategyId ? (
              <CEOChatStage2Reflect
                question={messages[i - 1].content}
                answer={m.content}
                companyId={companyId}
                strategyId={strategyId}
              />
            ) : null}
            {m.role === 'assistant' &&
            m.consultKey &&
            companyId &&
            strategyId &&
            (!selection || consultKeyOf(selection) === m.consultKey) ? (
              <CEOChatStage5Reflect
                question={i > 0 && messages[i - 1].role === 'user' ? messages[i - 1].content : ''}
                answer={m.content}
                execKey={m.consultKey}
                companyId={companyId}
                strategyId={strategyId}
              />
            ) : null}
            </div>
          </div>
        ))}
        {!messages.some((m) => m.role === 'user') && (
          <div className="flex flex-col gap-2">
            {STARTER_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void send(q)}
                disabled={sending || !userOK || shouldWaitForRestore}
                className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-left text-[13px] text-zinc-800 transition hover:border-accent/40 hover:bg-accent-soft disabled:text-zinc-400 disabled:hover:border-zinc-200 disabled:hover:bg-white"
              >
                {q}
              </button>
            ))}
          </div>
        )}
        {pendingLogEdit && pendingLogEdit.companyId === companyId && pendingLogEdit.strategyId === strategyId && <CEOChatLogEditCard key={`${pendingLogEdit.companyId}:${pendingLogEdit.strategyId}:${pendingLogEdit.command.logId}:${pendingLogEdit.command.text}`} {...pendingLogEdit} onDone={(message) => { setPendingLogEdit(null); postProposalResult(message); }} />}
        {pendingProposal && companyId && pendingProposal.companyId === companyId && pendingProposal.pathname === (pathname ?? '') ? (
          <CEOChatProposalCard proposal={pendingProposal} pathname={pathname ?? ''} onResult={postProposalResult}
            onStage2Saved={() => { if (pathname !== '/stage2') router.push('/stage2'); }} />
        ) : null}
        {sending && (
          <div className="mr-auto inline-flex items-center gap-2 rounded-lg bg-white border border-zinc-200 px-2 py-1 text-[12px] text-zinc-500">
            <span className="h-2 w-2 animate-pulse rounded-full" />
            思考中…
          </div>
        )}
      </div>

      <div className="shrink-0 border-t px-5 py-3">
        <div className="space-y-2">
          {selection && (
            <p className="text-[12px] text-slate-600">
              相談中：<span className="font-semibold text-slate-800">{selection.projectTitle}</span>（{selection.departmentName}）
            </p>
          )}
          {notice && (
            <p role="status" className="text-[12px] text-bluegray-deep">
              {notice}
            </p>
          )}
          {showVoice ? (
            <CEOChatVoiceControls
              inputMode={inputMode}
              onInputModeChange={setInputMode}
              status={voice.status}
              notice={voice.notice}
              disabled={!!sending || !userOK || !!shouldWaitForRestore}
              onStart={voice.start}
              onStop={() => voice.stop()}
              onResume={voice.resume}
              replyMode={voice.replyMode}
              onReplyModeChange={changeReplyMode}
              autoRead={autoRead}
              onAutoReadChange={changeAutoRead}
              speaking={speaking}
              onStopReading={stopReadingAll}
              liveAvailable={gptLiveAllowed && !voiceOff}
              liveStatus={voiceOff ? 'off' : liveVoice.status}
              liveNotice={voiceOff ? 'この企業では音声機能が無効です。' : liveVoice.notice}
              onLiveStart={() => {
                if (voice.status !== 'off') voice.stop();
                if (!voiceOff) void liveVoice.start();
              }}
              onLiveStop={() => liveVoice.stop()}
            />
          ) : null}
          {showTextInput ? (
          <textarea
            ref={textareaRef}
            className="w-full min-h-[88px] resize-none overflow-hidden rounded-lg border border-zinc-200 bg-white p-3 text-[14px] leading-6 outline-none focus:ring-2 focus:ring-zinc-300"
            placeholder={
              shouldWaitForRestore
                ? '戦略データを読み込み中…'
                : readyAll
                ? '質問を入力してください'
                : !userOK
                ? 'ユーザーを読み込み中…'
                : '準備中…'
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onInput={autoResize}
            onKeyDown={onKeyDown}
            rows={3}
            disabled={sending || !userOK || shouldWaitForRestore}
          />
          ) : null}
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-gray-400">
              {showTextInput ? 'Enterで送信' : null}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={sending || !userOK || shouldWaitForRestore}
                className="rounded-md px-3 py-2 text-[12px] hover:bg-gray-100 min-h-[2.5rem] sm:min-h-auto disabled:text-gray-400"
                type="button"
              >
                資料を添付
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.xlsx,.xls,.csv"
                multiple
                className="hidden"
                aria-label="資料を添付"
                onChange={attachDocuments}
              />
              <button
                onClick={() => { clearCeoChat(); }}
                className="rounded-md px-3 py-2 text-[12px] hover:bg-gray-100 min-h-[2.5rem] sm:min-h-auto"
                type="button"
              >
                クリア
              </button>
              {showTextInput ? (
                <button
                  onClick={() => { if (input.trim()) void send(input); }}
                  disabled={!inputOK || sending || !userOK || shouldWaitForRestore}
                  className={`rounded-md px-4 py-2 text-[12px] font-semibold min-h-[2.5rem] sm:min-h-auto transition ${
                    (!inputOK || sending || !userOK || shouldWaitForRestore) ? 'bg-zinc-200 text-zinc-500' : 'bg-accent-action text-white hover:bg-accent-hover'
                  }`}
                  type="button"
                >
                  送信
                </button>
              ) : null}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
