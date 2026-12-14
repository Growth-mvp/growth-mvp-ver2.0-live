// /components/CEOChatProposalCard.tsx
'use client';

import React, { useState } from 'react';
import { supabase } from '@/utils/supabase/client';
import { useStrategyStore } from '@/store/strategyStore';
import { appendCeoIntent, contextDepartments, issueProposalOf, stage3AnswerOf, type OperationProposal } from '@/lib/aiOperations/instruction';
import { applyStageOp, formatYen, revenueOf, type Row } from '@/lib/aiOperations/applyDirect';
import { saveSentenceOf, waitForSaveSettled } from '@/lib/aiOperations/saveSettle';
import { applyStage2Op } from '@/lib/stage2/stage2Apply';
import { approveStage2Input } from '@/lib/stage2/stage2InputClient';
import { useStage2CommandStore } from '@/lib/stage2/stage2Command';
import { useAiHighlightStore } from '@/store/aiHighlightStore';
import { ISSUE_DESCRIPTION_MAX, ISSUE_TITLE_MAX } from '@/lib/aiOperations/consultOperation';
import { proposalBlockReason, proposalStaleReason } from '@/lib/aiOperations/guard';
import { useOperationProposalStore } from '@/lib/aiOperations/proposalStore';
import { planOps, planStore, stage4ViewNote } from '@/lib/aiOperations/stage4Client';
import { currentKrKey, monthLabelOf } from '@/lib/aiOperations/stage5Client';
import { currentStage5FinanceKey } from '@/lib/aiOperations/stage5FinanceActual';
import { krSaveDenialMessage, saveKrActualAt } from '@/lib/stage5/krActualSave';
import { effectItemKey, type FinanceActualChange } from '@/lib/stage5/financeActuals';
import { writeFinanceActualBatch } from '@/lib/stage5/financeActualStore';
import { writeActionProgress } from '@/lib/stage5/actionProgressStore';
import { progressOf } from '@/lib/stage5/actionProgress';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import { actualMonthRefusal } from '@/lib/stage5/stoppedActuals';
import { stage6InputSource, useStage6CommandStore } from '@/lib/aiOperations/stage6Command';
import { stage6DisplayValue, stage6RawValue } from '@/lib/aiOperations/stage6Input';
import { useUserStore } from '@/store/userStore';
import { consultPayloadFor } from '@/lib/consult/consultFocus';
import { useConsultFocusStore } from '@/store/consultFocusStore';

const SAVE_FAILED_MESSAGE =
  '保存されませんでした。ほかの画面で内容が更新された可能性があります。保存済みのデータは変わっていません。画面を再読み込みして、内容を確かめてからもう一度指示してください。';

type Props = {
  proposal: OperationProposal;
  pathname: string;
  onResult: (message: string) => void;
  onStage2Saved?: () => void;
};

type StoreStep = { stepNumber: number; question: string; reason?: string; answer: string } & Record<string, unknown>;
type StoreDept = { name: string; answers2?: Array<{ chapterIndex: number; chapterTitle: string; steps: StoreStep[] } & Record<string, unknown>> } & Record<string, unknown>;

function stage5ProgressCommentOf(departments: unknown, projectId: string, actionKey: string): string {
  const list = Array.isArray(departments) ? departments : [];
  const loc = locateProject(list, projectId);
  if (!loc.ok) return '';
  const project = ((list as Array<{ projects?: unknown[] }>)[loc.di]?.projects ?? [])[loc.pi];
  return progressOf(project)[actionKey]?.result ?? '';
}

function stage3MissionOf(departments: unknown, departmentName: string): string {
  const dept = ((Array.isArray(departments) ? departments : []) as StoreDept[]).find((d) => d.name === departmentName);
  return typeof dept?.mission === 'string' ? dept.mission.trim() : '';
}

function stage3WorkFieldOf(departments: unknown, departmentName: string, item: 'strategicRole' | 'missionDescription' | 'currentPosition'): string {
  const dept = ((Array.isArray(departments) ? departments : []) as Array<Record<string, unknown>>).find((d) => d.name === departmentName);
  const value = dept?.[item];
  return typeof value === 'string' ? value.trim() : '';
}

function stage3KeyIssuesOf(departments: unknown, departmentName: string): string[] {
  const dept = ((Array.isArray(departments) ? departments : []) as Array<Record<string, unknown>>).find((d) => d.name === departmentName);
  return Array.isArray(dept?.keyIssues) ? dept.keyIssues.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [];
}

function stage3ProjectFieldOf(departments: unknown, projectId: string, field: 'title' | 'reason' | 'hypothesis' | 'description'): string {
  const list = Array.isArray(departments) ? departments as Array<{ projects?: unknown[] }> : [];
  const hits = list.flatMap((d) => Array.isArray(d.projects) ? d.projects : []).filter((p) =>
    p && typeof p === 'object' && String((p as Record<string, unknown>).id ?? '') === projectId,
  ) as Array<Record<string, unknown>>;
  return hits.length === 1 ? String(hits[0][field] ?? '').trim() : '';
}

/** 入力案の確認と承認。承認するまで保存しない。承認後は、会社・画面・revision を確かめ直してから既存の保存処理で保存する */
export default function CEOChatProposalCard({ proposal, pathname, onResult, onStage2Saved }: Props) {
  const [addition, setAddition] = useState(
    proposal.kind === 'stage2.ceoIntent'
      ? proposal.addition
      : proposal.kind === 'stage3.question'
        ? proposal.answer
        : proposal.kind === 'stage3.mission'
          ? proposal.after
        : proposal.kind === 'stage3.workField'
          ? proposal.after
        : proposal.kind === 'stage3.keyIssueAdd'
          ? proposal.addition
        : proposal.kind === 'stage3.projectField'
          ? proposal.after
        : proposal.kind === 'stage1.issue'
          ? proposal.title
          : '',
  );
  const needsText = proposal.kind === 'stage2.ceoIntent' || proposal.kind === 'stage3.question' || proposal.kind === 'stage3.mission' || proposal.kind === 'stage3.workField' || proposal.kind === 'stage3.keyIssueAdd' || proposal.kind === 'stage3.projectField' || proposal.kind === 'stage1.issue';
  const applyVerb =
    proposal.kind === 'stage1.revenue' || proposal.kind === 'stage1.op' ? '反映' : proposal.kind === 'stage1.remove' ? '削除' : '保存';
  const [issueDescription, setIssueDescription] = useState(proposal.kind === 'stage1.issue' ? proposal.description : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const discard = (message: string) => {
    useOperationProposalStore.getState().clearPending();
    onResult(message);
  };

  const approve = async () => {
    if (busy) return;
    if (proposal.kind === 'stage2.input') {
      const stillPending = () => useOperationProposalStore.getState().pending === proposal && window.location.pathname === pathname;
      setBusy(true);
      setError(null);
      const result = await approveStage2Input(proposal, stillPending);
      setBusy(false);
      if (result.saved) onStage2Saved?.();
      if (!stillPending()) {
        if (result.saved) onResult(result.message);
        return;
      }
      if (result.discard) discard(result.message);
      else setError(result.message);
      return;
    }
    if (proposal.kind === 'stage2.remove' || proposal.kind === 'stage2.commit') {
      const current = useStrategyStore.getState();
      if (current.companyId !== proposal.companyId || current.strategyId !== proposal.strategyId) {
        discard('企業が切り替わったため、入力案を破棄しました。');
        return;
      }
      if (pathname !== '/stage2') {
        setError('STAGE2の画面で承認してください。');
        return;
      }
      if (proposal.kind === 'stage2.commit') {
        // 確定は、画面の準備と権限の確認を経て、画面の処理が一度だけ実行する（ここでは依頼を置くだけ）
        useStage2CommandStore.getState().request({
          kind: 'commit',
          companyId: proposal.companyId,
          strategyId: proposal.strategyId,
          userId: useUserStore.getState().user?.id ?? '',
        });
        discard('全社戦略の確定を開始します。結果は、この会話に表示します。');
        return;
      }
      setBusy(true);
      setError(null);
      const result = await applyStage2Op(proposal.op);
      setBusy(false);
      if (result.ok) discard(result.message);
      else setError(result.message);
      return;
    }
    if (proposal.kind === 'stage1.op' || proposal.kind === 'stage1.remove') {
      const current = useStrategyStore.getState();
      if (current.companyId !== proposal.companyId || current.strategyId !== proposal.strategyId) {
        discard('企業が切り替わったため、入力案を破棄しました。');
        return;
      }
      setBusy(true);
      setError(null);
      const result = await applyStageOp(proposal.op);
      setBusy(false);
      if (result.ok) discard(result.message);
      else setError(result.message);
      return;
    }
    const st = useStrategyStore.getState();
    const screen = {
      companyId: st.companyId ?? null,
      strategyId: st.strategyId ?? null,
      pathname,
      dirty: Boolean(st.dirty),
    };
    const blocked = proposalBlockReason(proposal, screen);
    if (blocked) {
      if (blocked.discard) discard(blocked.message);
      else setError(blocked.message);
      return;
    }
    const current =
      proposal.kind === 'stage2.ceoIntent'
        ? { ceoIntent: st.ceoIntent ?? '' }
        : proposal.kind === 'stage1.issue'
          ? { stage1IssueTitles: ((st.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? '') }
          : proposal.kind === 'stage3.question'
            ? { stage3Answer: stage3AnswerOf(contextDepartments(st.departments as unknown as StoreDept[]), proposal.departmentName, proposal.stepNumber) }
            : proposal.kind === 'stage3.mission'
              ? { stage3Mission: stage3MissionOf(st.departments, proposal.departmentName) }
            : proposal.kind === 'stage3.workField'
              ? { stage3WorkField: stage3WorkFieldOf(st.departments, proposal.departmentName, proposal.item) }
            : proposal.kind === 'stage3.keyIssueAdd'
              ? { stage3KeyIssues: stage3KeyIssuesOf(st.departments, proposal.departmentName) }
            : proposal.kind === 'stage3.projectField'
              ? { stage3ProjectField: proposal.before } /* 作業版の値は画面から見えないため、施策の値の照合は保存時のサーバーに任せる */
            : proposal.kind === 'stage4.plan' || proposal.kind === 'stage4.adopt'
              ? { stage4Version: proposal.expectedVersion }
              : proposal.kind === 'stage5.kr'
                ? { stage5KrKey: currentKrKey(st.departments, proposal.projectId, proposal.krId) }
              : proposal.kind === 'stage5.financeActual'
                ? { stage5FinanceKey: currentStage5FinanceKey(st.departments, proposal.projectId, proposal.itemKey, proposal.ym) }
              : proposal.kind === 'stage5.progressComment'
                ? { stage5ProgressComment: stage5ProgressCommentOf(st.departments, proposal.projectId, proposal.actionKey) }
              : proposal.kind === 'stage6.input'
                ? { stage6InputValue: stage6RawValue(stage6InputSource(st.csvFinanceData, proposal.companyId, proposal.strategyId), proposal.field, proposal.companyId, proposal.year) }
              : { revenueYen: revenueOf(st.financePL as Row[] | undefined, proposal.year) };
    if ((proposal.kind === 'stage4.plan' || proposal.kind === 'stage4.adopt') && !stage4ViewingMatches(proposal)) {
      discard('表示中の施策が切り替わったため、入力案を破棄しました。現在の施策を開いてもう一度指示してください。');
      return;
    }
    const stale = proposalStaleReason(proposal, current);
    if (stale) {
      discard(stale.message);
      return;
    }
    if (needsText && addition.trim() === '') {
      setError('入力してください。');
      return;
    }
    if (proposal.kind === 'stage1.issue') {
      const check = issueProposalOf(addition, issueDescription, {
        companyId: proposal.companyId,
        strategyId: proposal.strategyId,
        ceoIntent: '',
        revenueYenByYear: {},
        stage1IssueTitles: ((st.stage1Issues ?? []) as Array<{ title?: string }>).map((i) => i.title ?? ''),
      });
      if (check.kind === 'clarify') {
        setError(check.message);
        return;
      }
    }

    setBusy(true);
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const res = token
        ? await fetch('/api/ai-operations/authorize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              companyId: proposal.companyId,
              strategyId: proposal.strategyId,
              operation: proposal.kind,
              ...((proposal.kind === 'stage3.mission' || proposal.kind === 'stage3.workField' || proposal.kind === 'stage3.keyIssueAdd' || proposal.kind === 'stage3.projectField') ? { expectedRevision: proposal.expectedRevision } : {}),
              ...(proposal.kind === 'stage1.revenue' ? { year: proposal.year } : {}),
              ...(proposal.kind === 'stage5.kr' ? { projectId: proposal.projectId, asOf: proposal.asOf } : {}),
              ...(proposal.kind === 'stage5.financeActual' ? {
                projectId: proposal.projectId, asOf: proposal.ym, itemKey: proposal.itemKey, expectedBeforeKey: proposal.beforeKey,
                additionalCostBeforeKey: proposal.additionalCost?.beforeKey,
              } : {}),
              ...(proposal.kind === 'stage5.progressComment' ? {
                projectId: proposal.projectId, actionKey: proposal.actionKey, expectedBeforeComment: proposal.beforeComment,
              } : {}),
              ...(proposal.kind === 'stage6.input' ? {
                stage6Field: proposal.field, year: proposal.year, expectedBeforeValue: proposal.savedBeforeValue === undefined ? proposal.beforeValue : proposal.savedBeforeValue,
              } : {}),
            }),
          })
        : null;
      if (!res || !res.ok) {
        // 施策の条件（担当者・開始・中止）で止めた理由は、そのまま示す
        const denied = res ? ((await res.json().catch(() => null)) as { reason?: string } | null) : null;
        if ((proposal.kind === 'stage3.mission' || proposal.kind === 'stage3.workField' || proposal.kind === 'stage3.keyIssueAdd' || proposal.kind === 'stage3.projectField') && res?.status === 409) {
          discard('入力案を作った後に戦略データが更新されたため、保存しませんでした。再読み込みしてもう一度指示してください。');
          return;
        }
        if (proposal.kind === 'stage6.input' && res?.status === 409) {
          discard('入力案を作った後に、対象の入力値が変わったため保存しませんでした。再読み込みしてから、もう一度指示してください。');
          return;
        }
        if (proposal.kind === 'stage5.progressComment' && res?.status === 409) {
          discard('入力案を作った後に進捗メモが変わったため、保存しませんでした。最新の内容を確認して、もう一度指示してください。');
          return;
        }
        const reasonText = proposal.kind === 'stage5.kr' && denied?.reason ? krSaveDenialMessage(denied.reason) : null;
        if (reasonText && proposal.kind === 'stage5.kr') {
          discard(`「${proposal.projectTitle}」の${monthLabelOf(proposal.asOf)}の実績は保存しませんでした。${reasonText}`);
          return;
        }
        if (proposal.kind === 'stage5.financeActual' && denied?.reason) {
          const financeReason: Record<string, string> = {
            'actual-changed': '入力案を作った後に、この年月の財務実績が更新されました。再読み込みしてから、もう一度指示してください。',
            'month-refused': '中止した月より後の実績は登録できません。対象年月を確認してください。',
            'item-missing': '対象の財務項目を保存済みデータで確認できませんでした。再読み込みしてください。',
            'project-missing': '対象施策が実績登録の対象にありません。除外状態や選択中の会社を確認してください。',
            'query-failed': '保存済みデータを確認できませんでした。時間をおいて再度お試しください。',
          };
          discard(financeReason[denied.reason] ?? '対象の財務実績を確認できなかったため、保存しませんでした。再読み込みしてください。');
          return;
        }
        setError('承認の確認ができませんでした。所属と権限を確認して、もう一度お試しください。');
        return;
      }
      if (proposal.kind === 'stage3.keyIssueAdd') {
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        const currentIssues = stage3KeyIssuesOf(latest.departments, proposal.departmentName);
        const unchanged = currentIssues.length === proposal.before.length && currentIssues.every((item, index) => item === proposal.before[index]);
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId || latest.strategyId !== proposal.strategyId || !unchanged) {
          discard('入力案を作った後に会社・データ版・重点課題が変わったため、保存しませんでした。もう一度指示してください。');
          return;
        }
        const saved = await fetch('/api/stage3/strategy-book/ai-edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            companyId: proposal.companyId,
            strategyId: proposal.strategyId,
            expectedRevision: proposal.expectedRevision,
            departmentName: proposal.departmentName,
            departmentKey: proposal.departmentKey,
            item: 'keyIssues',
            before: proposal.before,
            after: addition.trim(),
          }),
        });
        if (!saved.ok) {
          const failure = (await saved.json().catch(() => null)) as { error?: string } | null;
          if (failure?.error === 'revision_changed' || failure?.error === 'target_changed' || failure?.error === 'version_conflict') {
            discard('対象部門の重点課題または作業版が更新されていたため、保存しませんでした。再読み込みしてもう一度指示してください。');
          } else if (failure?.error === 'list_full') {
            discard('重点課題が上限の50件に達しているため、追加しませんでした。既存の項目を確認してください。');
          } else setError(SAVE_FAILED_MESSAGE);
          return;
        }
        window.dispatchEvent(new Event('growth:stage3-workspace-updated'));
        discard(`「${proposal.departmentName}」の重点課題を1件、STAGE3の作業版に追加しました。既存の項目は維持し、正式データはまだ変更していません。確定前に内容を確認してください。`);
        return;
      }
      if (proposal.kind === 'stage3.projectField') {
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId || latest.strategyId !== proposal.strategyId) {
          discard(`入力案を作った後に会社・データ版・施策の${proposal.fieldLabel}が変わったため、保存しませんでした。もう一度指示してください。`);
          return;
        }
        const saved = await fetch('/api/stage3/strategy-book/ai-project-edit', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ companyId: proposal.companyId, strategyId: proposal.strategyId, expectedRevision: proposal.expectedRevision,
            departmentName: proposal.departmentName, departmentKey: proposal.departmentKey, projectId: proposal.projectId,
            field: proposal.field, before: proposal.before, after: addition.trim(), candidateVersion: proposal.candidateVersion }),
        });
        if (!saved.ok) {
          const failure = (await saved.json().catch(() => null)) as { error?: string } | null;
          const message = failure?.error === 'revision_changed' || failure?.error === 'target_changed' || failure?.error === 'version_conflict'
            ? '対象施策またはSTAGE3の作業版が更新されていたため、保存しませんでした。再読み込みしてもう一度指示してください。'
            : failure?.error === 'duplicate_title' ? '同じ部門に同じ名称の施策があるため、名称を変更しませんでした。'
              : SAVE_FAILED_MESSAGE;
          if (failure?.error === 'revision_changed' || failure?.error === 'target_changed' || failure?.error === 'version_conflict' || failure?.error === 'duplicate_title') discard(message);
          else setError(message);
          return;
        }
        window.dispatchEvent(new Event('growth:stage3-workspace-updated'));
        discard(`「${proposal.projectTitle}」の${proposal.fieldLabel}をSTAGE3の作業版に保存しました。正式データはまだ変わっていません。戦略書画面で確認してください。`);
        return;
      }
      if (proposal.kind === 'stage3.mission' || proposal.kind === 'stage3.workField') {
        const item = proposal.kind === 'stage3.mission' ? 'mission' : proposal.item;
        const itemLabel = proposal.kind === 'stage3.mission' ? 'ミッション' : proposal.itemLabel;
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        const currentValue = proposal.kind === 'stage3.mission'
          ? stage3MissionOf(latest.departments, proposal.departmentName)
          : stage3WorkFieldOf(latest.departments, proposal.departmentName, proposal.item);
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId || latest.strategyId !== proposal.strategyId || currentValue !== proposal.before) {
          discard(`入力案を作った後に会社・データ版・対象部門の${itemLabel}が変わったため、保存しませんでした。もう一度指示してください。`);
          return;
        }
        const saved = await fetch('/api/stage3/strategy-book/ai-edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            companyId: proposal.companyId,
            strategyId: proposal.strategyId,
            expectedRevision: proposal.expectedRevision,
            departmentName: proposal.departmentName,
            departmentKey: proposal.departmentKey,
            item,
            before: proposal.before,
            after: addition.trim(),
          }),
        });
        if (!saved.ok) {
          const failure = (await saved.json().catch(() => null)) as { error?: string } | null;
          if (failure?.error === 'revision_changed' || failure?.error === 'target_changed' || failure?.error === 'version_conflict') {
            discard(`対象の${itemLabel}または作業版が更新されていたため、保存しませんでした。再読み込みしてもう一度指示してください。`);
          } else setError(SAVE_FAILED_MESSAGE);
          return;
        }
        window.dispatchEvent(new Event('growth:stage3-workspace-updated'));
        discard(`「${proposal.departmentName}」の${itemLabel}変更案をSTAGE3の作業版に保存しました。正式な戦略データはまだ変わっていません。確定前に内容を確認してください。`);
        return;
      }
      if (proposal.kind === 'stage5.kr') {
        await approveStage5Kr(proposal, discard, setError);
        return;
      }
      if (proposal.kind === 'stage5.financeActual') {
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId || latest.strategyId !== proposal.strategyId ||
            currentStage5FinanceKey(latest.departments, proposal.projectId, proposal.itemKey, proposal.ym) !== proposal.beforeKey) {
          discard('入力案を作った後に会社・データ版・財務実績が変わったため、保存しませんでした。もう一度指示してください。');
          return;
        }
        const who = useUserStore.getState();
        const changes: FinanceActualChange[] = [{
          itemKey: proposal.itemKey, ym: proposal.ym, amountYen: proposal.amountYen, note: proposal.note,
          expectedBeforeKey: proposal.beforeKey, grossMarginPct: proposal.grossMarginPct, additionalSgaYen: proposal.additionalSgaYen,
        }];
        if (proposal.additionalCost) {
          changes.push({
            itemKey: effectItemKey('COST_INCREASE'), ym: proposal.ym, amountYen: proposal.additionalCost.amountYen,
            expectedBeforeKey: proposal.additionalCost.beforeKey, note: proposal.additionalCost.note,
          });
        }
        const saved = await writeFinanceActualBatch({
          companyId: proposal.companyId,
          strategyId: proposal.strategyId,
          projectId: proposal.projectId,
          userId: who.user?.id ?? '',
        }, changes);
        if (saved.ok) {
          discard(`「${proposal.projectTitle}」の${monthLabelOf(proposal.ym)}の財務実績を保存しました。`);
        } else {
          discard(saved.message);
        }
        return;
      }
      if (proposal.kind === 'stage5.progressComment') {
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId ||
            latest.strategyId !== proposal.strategyId || stage5ProgressCommentOf(latest.departments, proposal.projectId, proposal.actionKey) !== proposal.beforeComment) {
          discard('入力案を作った後に会社・データ版・進捗メモが変わったため、保存しませんでした。もう一度指示してください。');
          return;
        }
        const who = useUserStore.getState();
        const saved = await writeActionProgress({
          companyId: proposal.companyId, strategyId: proposal.strategyId, projectId: proposal.projectId,
          allowedKeys: [proposal.actionKey], actionKey: proposal.actionKey, patch: { result: proposal.afterComment },
          userId: who.user?.id ?? '', expectedResult: proposal.beforeComment,
        });
        if (saved.ok) discard(`「${proposal.projectTitle}」の実施事項「${proposal.actionTitle}」の進捗メモを保存しました。`);
        else discard(saved.message);
        return;
      }
      if (proposal.kind === 'stage6.input') {
        const { revision: serverRevision } = (await res.json()) as { revision?: number };
        const latest = useStrategyStore.getState();
        if (typeof serverRevision !== 'number' || latest.revision !== serverRevision || latest.companyId !== proposal.companyId || latest.strategyId !== proposal.strategyId ||
            stage6RawValue(stage6InputSource(latest.csvFinanceData, latest.companyId, latest.strategyId), proposal.field, latest.companyId, proposal.year) !== proposal.beforeValue) {
          discard('入力案を作った後に会社・データ版・STAGE6の条件が変わったため、反映しませんでした。もう一度指示してください。');
          return;
        }
        useStage6CommandStore.getState().setPending({
          companyId: proposal.companyId,
          strategyId: proposal.strategyId,
          field: proposal.field,
          ...(proposal.year !== undefined ? { year: proposal.year } : {}),
          beforeValue: proposal.beforeValue,
          value: proposal.value,
        });
        discard(`STAGE6の${proposal.label}を${stage6DisplayValue(proposal.field, proposal.value)}にする案を画面の入力欄へ送りました。画面に反映されたことと計算結果を確認し、保存する場合はSTAGE6の「財務計画を保存」を押してください。`);
        return;
      }
      if (proposal.kind === 'stage4.adopt') {
        await approveStage4Adopt(proposal, discard, setError);
        return;
      }
      if (proposal.kind === 'stage4.plan') {
        await approveStage4(proposal, discard, setError);
        return;
      }
      const { revision: serverRevision } = (await res.json()) as { revision?: number };

      const after = useStrategyStore.getState();
      if (typeof serverRevision !== 'number' || after.revision !== serverRevision) {
        discard('ほかの画面で内容が更新されたため、入力案を破棄しました。保存していません。もう一度指示してください。');
        return;
      }
      const reRead = proposalBlockReason(proposal, {
        companyId: after.companyId ?? null,
        strategyId: after.strategyId ?? null,
        pathname,
        dirty: Boolean(after.dirty),
      });
      if (reRead) {
        if (reRead.discard) discard(reRead.message);
        else setError(reRead.message);
        return;
      }

      if (proposal.kind === 'stage1.issue') {
        const issues = (after.stage1Issues ?? []) as Array<{ title?: string } & Record<string, unknown>>;
        if (issues.length >= 5) {
          discard('経営課題が5件あるため、入力案を破棄しました。保存していません。');
          return;
        }
        const nextIssues = [
          ...issues,
          { title: addition.trim(), description: issueDescription.trim(), linkedMetrics: [], scope: 'company' as const },
        ];
        const saved = await useStrategyStore.getState().saveStrategyData({
          reason: 'stage1:ai-operation',
          conflictRetry: false,
          patch: { stage1Issues: nextIssues as never },
        });
        if (!saved.ok) {
          setError(SAVE_FAILED_MESSAGE);
          return;
        }
        discard(`経営課題に「${addition.trim()}」を追加して保存しました。`);
        return;
      }

      if (proposal.kind === 'stage2.ceoIntent') {
        const nextIntent = appendCeoIntent(proposal.before, addition).trim();
        const saved = await useStrategyStore.getState().saveStrategyData({
          reason: 'stage2:ai-operation',
          conflictRetry: false,
          patch: { ceoIntent: nextIntent },
        });
        if (!saved.ok) {
          setError(SAVE_FAILED_MESSAGE);
          return;
        }
        discard('「経営者の思い」に追加して保存しました。再読込しても残っています。');
        return;
      }

      if (proposal.kind === 'stage3.question') {
        const prevDepts = (after.departments ?? []) as unknown as StoreDept[];
        const idx = prevDepts.findIndex((d) => d.name === proposal.departmentName);
        if (idx < 0) {
          discard('部門が見つからないため、入力案を破棄しました。保存していません。');
          return;
        }
        const dept = prevDepts[idx];
        const chapters = dept.answers2 ?? [];
        const steps = (chapters[0]?.steps ?? []).map((s) => (s.stepNumber === proposal.stepNumber ? { ...s, answer: addition.trim() } : s));
        const nextChapters = [{ ...(chapters[0] ?? { chapterIndex: 0, chapterTitle: '6つの問い' }), steps }, ...chapters.slice(1)];
        const nextDepts = prevDepts.map((d, i) => (i === idx ? { ...d, answers2: nextChapters } : d));
        const saved = await useStrategyStore.getState().saveStrategyData({
          reason: 'stage3:ai-operation',
          conflictRetry: false,
          patch: { departments: nextDepts as never },
        });
        if (!saved.ok) {
          setError(SAVE_FAILED_MESSAGE);
          return;
        }
        discard(`${proposal.departmentName}の6つの問い ${proposal.stepNumber}番目に回答を保存しました。`);
        return;
      }

      const prevPL = (after.financePL ?? []) as Row[];
      const idx = prevPL.findIndex((r) => r.year === proposal.year);
      const nextPL: Row[] =
        idx >= 0
          ? prevPL.map((r, i) => (i === idx ? { ...r, revenue: proposal.afterYen } : r))
          : [...prevPL, { year: proposal.year, revenue: proposal.afterYen }].sort((a, b) => a.year - b.year);
      after.setFinancePL(nextPL as never);
      if (useStrategyStore.getState().financePL !== nextPL) {
        setError('売上高を反映できませんでした。年度と金額を確かめて、もう一度指示してください。');
        return;
      }
      useAiHighlightStore.getState().flash(`stage1.finance.pl.revenue.${proposal.year}`);
      const status = await waitForSaveSettled();
      discard(`${proposal.year}年度の全社売上高を${formatYen(proposal.afterYen)}で入力欄に反映しました。${saveSentenceOf(status)}`);
    } catch {
      setError('保存の結果を確認できませんでした。画面を再読み込みして、内容を確かめてください。');
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    useOperationProposalStore.getState().clearPending();
    onResult('入力案を取り消しました。保存していません。');
  };

  const isConflict =
    (proposal.kind === 'stage1.revenue' && proposal.beforeYen !== null) ||
    (proposal.kind === 'stage1.op' && proposal.op.expectedBefore != null) ||
    (proposal.kind === 'stage3.question' && proposal.before !== '');
  const ceoPreview = proposal.kind === 'stage2.ceoIntent' ? appendCeoIntent(proposal.before, addition) : '';

  return (
    <section aria-label="入力案の確認" className="mb-2 max-w-[90%] space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[13px] text-zinc-900">
      <p className="font-semibold">入力案（まだ保存していません）</p>
      {proposal.kind === 'stage2.ceoIntent' ? (
        <>
          <p className="text-zinc-700">対象：STAGE2「経営者の思い」（既存の文章は残し、末尾に追加します）</p>
          <label className="block text-[12px] text-zinc-700">
            追加する文（編集できます）
            <textarea
              value={addition}
              onChange={(e) => setAddition(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900"
              disabled={busy}
            />
          </label>
          <div className="rounded-md bg-white p-2 text-[12px] text-zinc-700">
            <p className="mb-1 font-medium text-zinc-600">保存後の内容</p>
            <p className="whitespace-pre-wrap">{ceoPreview}</p>
          </div>
        </>
      ) : proposal.kind === 'stage3.question' ? (
        <>
          <p className="text-zinc-700">
            対象：STAGE3「{proposal.departmentName}」の6つの問い {proposal.stepNumber}番目
          </p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-700">問い：{proposal.question}</p>
          <label className="block text-[12px] text-zinc-700">
            回答（編集できます）
            <textarea
              value={addition}
              onChange={(e) => setAddition(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900"
              disabled={busy}
            />
          </label>
          <p className="text-[12px] text-zinc-600">現在の回答：{proposal.before || '（未回答）'}</p>
          {isConflict ? <p className="text-rose-700">登録済みの回答を、入力案の内容に置き換えます。内容を確かめてから承認してください。</p> : null}
        </>
      ) : proposal.kind === 'stage3.keyIssueAdd' ? (
        <>
          <p className="text-zinc-700">対象：STAGE3「{proposal.departmentName}」の重点課題・勝ち筋（作業版）</p>
          <div className="rounded-md bg-white p-2 text-[12px] text-zinc-700">
            <p className="mb-1 font-medium">現在の項目（{proposal.before.length}件）</p>
            {proposal.before.length ? <ul className="list-inside list-disc space-y-1">{proposal.before.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul> : <p>（未登録）</p>}
          </div>
          <label className="block text-[12px] text-zinc-700">
            追加する項目（編集できます・1000字以内）
            <textarea value={addition} onChange={(e) => setAddition(e.target.value)} rows={2} maxLength={1000} className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900" disabled={busy} />
          </label>
          <p className="text-[12px] text-zinc-600">承認すると既存項目を残して1件追加します。正式データへの反映は、戦略書の確定後です。</p>
        </>
      ) : proposal.kind === 'stage3.mission' || proposal.kind === 'stage3.workField' ? (
        <>
          <p className="text-zinc-700">対象：STAGE3「{proposal.departmentName}」の{proposal.kind === 'stage3.mission' ? 'ミッション' : proposal.itemLabel}（作業版）</p>
          <label className="block text-[12px] text-zinc-700">
            変更後（編集できます）
            <textarea value={addition} onChange={(e) => setAddition(e.target.value)} rows={3} className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900" disabled={busy} />
          </label>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-700">現在：{proposal.before || '（未入力）'}</p>
          <p className="text-[12px] text-zinc-600">承認すると変更案をSTAGE3の作業版に保存します。正式データへの反映は、戦略書の確定後です。</p>
        </>
      ) : proposal.kind === 'stage1.issue' ? (
        <>
          <p className="text-zinc-700">対象：STAGE1「論点整理」に、経営課題を1件追加します（既存の経営課題は変わりません）</p>
          <label className="block text-[12px] text-zinc-700">
            経営課題（編集できます・{ISSUE_TITLE_MAX}字以内）
            <textarea
              value={addition}
              onChange={(e) => setAddition(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900"
              disabled={busy}
            />
          </label>
          <label className="block text-[12px] text-zinc-700">
            説明文（任意・{ISSUE_DESCRIPTION_MAX}字以内。会話で話された内容に基づくものだけを残してください）
            <textarea
              value={issueDescription}
              onChange={(e) => setIssueDescription(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white p-2 text-[13px] text-zinc-900"
              disabled={busy}
            />
          </label>
          <p className="text-[12px] text-zinc-600">
            現在の経営課題：{proposal.beforeTitles.length}件（上限5件）。説明文は、AIが会話から作った案です。内容を確かめてから承認してください。
          </p>
        </>
      ) : proposal.kind === 'stage5.kr' ? (
        <>
          <p className="text-zinc-700">対象：STAGE5「{proposal.projectTitle}」の{proposal.krLabel}（{proposal.departmentName}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">
            {monthLabelOf(proposal.asOf)} の実績：{proposal.beforeValue === null ? '（未登録）' : `${proposal.beforeAsOf ? monthLabelOf(proposal.beforeAsOf) + ' ' : ''}${proposal.beforeValue}${proposal.unit}`} → <span className="font-medium">{proposal.value}{proposal.unit}</span>
          </p>
          <p className="text-[12px] text-zinc-600">承認すると、この実績の値だけを保存します。計画の目標や他の項目は変わりません。</p>
        </>
      ) : proposal.kind === 'stage5.financeActual' ? (
        <>
          <p className="text-zinc-700">対象：STAGE5「{proposal.projectTitle}」の{proposal.itemLabel}（{proposal.departmentName}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">
            {monthLabelOf(proposal.ym)} の実績：{proposal.beforeAmountYen === null ? '（未登録）' : `${proposal.beforeAmountYen.toLocaleString('ja-JP')}円`} → <span className="font-medium">{proposal.amountYen.toLocaleString('ja-JP')}円</span>
          </p>
          {proposal.grossMarginPct !== undefined && <p>実績粗利率：{proposal.beforeGrossMarginPct == null ? '未登録' : `${proposal.beforeGrossMarginPct}%`} → {proposal.grossMarginPct}%</p>}
          {proposal.additionalSgaYen !== undefined && <p>追加販管費：{proposal.beforeAdditionalSgaYen == null ? '未登録' : `${proposal.beforeAdditionalSgaYen.toLocaleString('ja-JP')}円`} → {proposal.additionalSgaYen.toLocaleString('ja-JP')}円</p>}
          {proposal.additionalCost && <p>追加費用：{proposal.additionalCost.beforeAmountYen === null ? '未登録' : `${proposal.additionalCost.beforeAmountYen.toLocaleString('ja-JP')}円`} → {proposal.additionalCost.amountYen.toLocaleString('ja-JP')}円</p>}
          {proposal.note ? <p className="text-[12px] text-zinc-600">既存の根拠メモを保持します。</p> : null}
          <p className="text-[12px] text-zinc-600">承認すると、表示された項目の月次実績を保存します。</p>
        </>
      ) : proposal.kind === 'stage5.progressComment' ? (
        <>
          <p className="text-zinc-700">対象：STAGE5「{proposal.projectTitle}」の実施事項 {proposal.actionNo}. {proposal.actionTitle}（{proposal.departmentName}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">変更前：{proposal.beforeComment || '（未入力）'}</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">変更後：{proposal.afterComment}</p>
          <p className="text-[12px] text-zinc-600">承認すると、この実施事項の進捗メモだけを保存します。進捗状態や計画内容は変わりません。</p>
        </>
      ) : proposal.kind === 'stage3.projectField' ? (
        <>
          <p className="text-zinc-700">対象：STAGE3「{proposal.projectTitle}」の{proposal.fieldLabel}（{proposal.departmentName}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">変更前：{proposal.before || '（未入力）'}</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">変更後：{addition.trim() || '（未入力）'}</p>
          <p className="text-[12px] text-zinc-600">承認するとSTAGE3の作業版に保存します。正式データは戦略書確定まで変わりません。</p>
        </>
      ) : proposal.kind === 'stage6.input' ? (
        <>
          <p className="text-zinc-700">対象：STAGE6「経営計画の実現見通し」の{proposal.label}</p>
          {proposal.year !== undefined ? <p className="text-zinc-700">対象：STAGE6の既存事業の年度別シナリオ条件（{proposal.label}）</p> : null}
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">
            {stage6DisplayValue(proposal.field, proposal.beforeValue)} → <span className="font-medium">{stage6DisplayValue(proposal.field, proposal.value)}</span>
          </p>
          <p className="text-[12px] text-zinc-600">承認すると試算条件の入力欄に反映します。計算結果を確かめ、保存はSTAGE6の「財務計画を保存」から行ってください。</p>
        </>
      ) : proposal.kind === 'stage4.adopt' ? (
        <>
          <p className="text-zinc-700">対象：STAGE4「{proposal.projectTitle}」の実行計画書（{proposal.departmentName}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-800">この計画を採用します。採用の後に計画の内容を変えると、採用は解除されます。</p>
          <p className="text-[12px] text-zinc-600">承認すると、採用の記録だけを保存します。AIの草案は変わりません。</p>
        </>
      ) : proposal.kind === 'stage4.plan' ? (
        <>
          <p className="text-zinc-700">対象：STAGE4「{proposal.projectTitle}」の実行計画書（{proposal.departmentName}）</p>
          <ul className="space-y-1 rounded-md bg-white p-2 text-[12px] text-zinc-800">
            {proposal.changes.map((c) => (
              <li key={c.itemId}>
                <span className="font-medium">{c.label}</span>：{c.before || '（未入力）'} → <span className="font-medium">{c.after}</span>
              </li>
            ))}
          </ul>
          <p className="text-[12px] text-zinc-600">承認すると、この項目だけを実行計画書に保存します。AIの草案は変わりません。</p>
        </>
      ) : proposal.kind === 'stage2.input' ? (
        <>
          <p className="font-medium">STAGE2 {proposal.preview.target}</p>
          <dl className="space-y-2 rounded-md bg-white p-2 text-[12px]">
            <div><dt className="font-medium">現在の値</dt><dd className="whitespace-pre-wrap break-words">{proposal.preview.before || '（空欄）'}</dd></div>
            <div><dt className="font-medium">変更後の値</dt><dd className="whitespace-pre-wrap break-words">{proposal.preview.after || '（空欄）'}</dd></div>
          </dl>
        </>
      ) : proposal.kind === 'stage2.remove' ? (
        <>
          <p className="text-zinc-700">対象：STAGE2「業績目標」の削除（{proposal.op.label}）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-700">{proposal.impact}</p>
          <p className="text-rose-700">この削除は取り消せません。内容を確かめてから承認してください。</p>
        </>
      ) : proposal.kind === 'stage2.commit' ? (
        <>
          <p className="text-zinc-700">対象：STAGE2「最終確定」（全社戦略の確定とSTAGE3への引き渡し）</p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-700">{proposal.impact}</p>
          <p className="text-rose-700">確定の前に、最終戦略の画面で内容を確かめてください。確定は、承認したときだけ行われます。</p>
        </>
      ) : proposal.kind === 'stage1.remove' ? (
        <>
          <p className="text-zinc-700">
            対象：STAGE1（{proposal.op.kind === 'segment.remove' ? `事業「${proposal.op.name}」` : `経営課題「${proposal.op.title}」`}）の削除
          </p>
          <p className="rounded-md bg-white p-2 text-[12px] text-zinc-700">{proposal.impact}</p>
          <p className="text-rose-700">この削除は取り消せません。内容を確かめてから承認してください。</p>
        </>
      ) : proposal.kind === 'stage1.op' ? (
        <>
          {proposal.op.kind === 'finance' ? (
            <>
              <p className="text-zinc-700">
                対象：STAGE1 財務（{proposal.op.segment ? `事業「${proposal.op.segment}」` : '全社'}・{proposal.op.year}年度の{proposal.op.label}）
              </p>
              <p>現在：{formatYen(proposal.op.expectedBefore ?? null)}<br />入力案：{formatYen(proposal.op.yen)}</p>
              <p className="text-rose-700">既存の値を大きく変えるため、内容を確かめてから承認してください。</p>
            </>
          ) : (
            <>
              <p className="text-zinc-700">対象：STAGE1 上場情報・評価指標（{proposal.op.field}）</p>
              <p className="rounded-md bg-white p-2">現在：{proposal.op.expectedBefore == null ? '未設定' : String(proposal.op.expectedBefore)} → 入力案：{proposal.op.display}</p>
              <p className="text-rose-700">上場情報・PBRは企業評価に影響するため、内容を確認してから反映してください。</p>
            </>
          )}
        </>
      ) : (
        <>
          <p className="text-zinc-700">
            対象：STAGE1 財務（全社・{proposal.year}年度の売上高）
          </p>
          <p>
            現在：{formatYen(proposal.beforeYen)}
            <br />
            入力案：{formatYen(proposal.afterYen)}
          </p>
          {isConflict ? (
            <p className="text-rose-700">登録済みの値を、入力案の値に置き換えます。内容を確かめてから承認してください。</p>
          ) : null}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void approve()}
          disabled={busy || (needsText && addition.trim() === '')}
          className="rounded-lg bg-accent-action px-3 py-1.5 text-[12px] font-medium text-white hover:bg-accent-hover disabled:bg-zinc-300"
        >
          {busy ? `${applyVerb}しています…` : isConflict ? `既存の値を置き換えて${applyVerb}` : proposal.kind === 'stage1.remove' || proposal.kind === 'stage2.remove' ? '削除を承認' : proposal.kind === 'stage2.commit' ? '確定を承認' : '承認して保存'}
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={busy}
          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[12px] text-zinc-700 hover:bg-zinc-50"
        >
          取り消す
        </button>
      </div>
      {error ? (
        <p role="status" className="text-[12px] text-rose-700">
          {error}
        </p>
      ) : null}
    </section>
  );
}

async function approveStage5Kr(
  proposal: Extract<OperationProposal, { kind: 'stage5.kr' }>,
  discard: (message: string) => void,
  setError: (message: string) => void,
) {
  const departments = useStrategyStore.getState().departments ?? [];
  const loc = locateProject(departments, proposal.projectId);
  if (!loc.ok) {
    discard('案件を正式データで確認できなかったため、保存しませんでした。画面を再読み込みしてください。');
    return;
  }
  const project: unknown = (departments as unknown as Array<{ projects?: unknown[] }>)[loc.di]?.projects?.[loc.pi];
  const refusal = actualMonthRefusal(project, proposal.asOf);
  if (refusal) {
    discard(`「${proposal.projectTitle}」は中止されているため、${monthLabelOf(proposal.asOf)}の実績は保存しませんでした。${refusal}`);
    return;
  }
  // 承認の通信の後で、保存の直前に、画面の実績が入力案の時点と同じかを確かめる（この間に await を挟まない）
  if (currentKrKey(departments, proposal.projectId, proposal.krId) !== proposal.beforeKey) {
    discard('入力案を作った後に、このKPIの実績が変わったため、保存しません。もう一度指示してください。');
    return;
  }
  const who = useUserStore.getState();
  const saved = await saveKrActualAt({
    departmentIndex: loc.di,
    projectIndex: loc.pi,
    krId: proposal.krId,
    actual: { value: proposal.value, asOf: proposal.asOf, recordedAt: new Date().toISOString() },
    actor: { userId: who.user?.id ?? '', role: who.role ?? null },
  });
  if (saved.ok) {
    discard(`「${proposal.projectTitle}」の${proposal.krLabel}の${monthLabelOf(proposal.asOf)}の実績を${proposal.value}${proposal.unit}で保存しました。`);
    return;
  }
  if (!saved.ok && saved.denied) {
    discard(`「${proposal.projectTitle}」の${monthLabelOf(proposal.asOf)}の実績は保存しませんでした。${saved.error}`);
    return;
  }
  if (!saved.ok) {
    setError(saved.error);
    return;
  }
}

function stage4ViewingMatches(proposal: Extract<OperationProposal, { kind: 'stage4.plan' | 'stage4.adopt' }>): boolean {
  if (!proposal.viewedProjectId) return true;
  const state = useStrategyStore.getState();
  const pathname = window.location.pathname;
  const focus = consultPayloadFor(useConsultFocusStore.getState().entries, pathname, state.strategyId ?? null);
  return pathname === '/okr' && state.companyId === proposal.companyId && state.strategyId === proposal.strategyId &&
    focus?.stage === 4 && focus.projectId === proposal.viewedProjectId && focus.projectId === proposal.projectId;
}

async function approveStage4Adopt(
  proposal: Extract<OperationProposal, { kind: 'stage4.adopt' }>,
  discard: (message: string) => void,
  setError: (message: string) => void,
) {
  if (!stage4ViewingMatches(proposal)) {
    discard('表示中の施策が切り替わったため、採用案を破棄しました。現在の施策を開いてもう一度指示してください。');
    return;
  }
  const key = { companyId: proposal.companyId, strategyId: proposal.strategyId, projectId: proposal.projectId };
  const out = await planOps().transition(key, proposal.expectedVersion, 'ADOPT');
  if (out.status === 'OK') {
    discard(`「${proposal.projectTitle}」の実行計画を採用しました。${stage4ViewNote('STAGE4の画面で採用の状態を確認できます。', 'この環境では計画書の画面が有効でないため、採用の状態は画面では確認できません。')}`);
    return;
  }
  if (out.status === 'BLOCKED') {
    discard(`採用できませんでした：${out.blockers.join('、')}。計画書の内容を直してから、もう一度指示してください。`);
    return;
  }
  if (out.status === 'CONFLICT') {
    discard('ほかで更新されたため、採用しませんでした。計画書を開き直してから、もう一度指示してください。');
    return;
  }
  if (out.status === 'NOT_READY') {
    discard('計画の作成が完了していないため、採用しませんでした。作成が終わってから、もう一度指示してください。');
    return;
  }
  if (out.status === 'NOT_FOUND') {
    discard('対象の計画が見つからなかったため、採用しませんでした。画面を再読み込みしてください。');
    return;
  }
  if (out.status === 'DENIED') {
    discard('この会社の実行計画を採用する権限がありません。');
    return;
  }
  if (out.status === 'INVALID') {
    discard(out.message);
    return;
  }
  setError(SAVE_FAILED_MESSAGE);
}

async function approveStage4(
  proposal: Extract<OperationProposal, { kind: 'stage4.plan' }>,
  discard: (message: string) => void,
  setError: (message: string) => void,
) {
  if (!stage4ViewingMatches(proposal)) {
    discard('表示中の施策が提案対象から切り替わったか確認できないため、入力案を破棄しました。現在の施策を開いてもう一度指示してください。');
    return;
  }
  const user = useUserStore.getState();
  const actor = { userId: user.user?.id ?? '', memberships: [{ companyId: proposal.companyId, role: user.role ?? 'member' }] };
  const key = { companyId: proposal.companyId, strategyId: proposal.strategyId, projectId: proposal.projectId };
  const loaded = await planStore().load(actor, key);
  if (loaded.status !== 'FOUND') {
    discard('実行計画書を読み込めなかったため、入力案を破棄しました。保存していません。');
    return;
  }
  const stale = proposalStaleReason(proposal, { stage4Version: loaded.record.version });
  if (stale) {
    discard(stale.message);
    return;
  }
  const userEdits = { ...(loaded.record.userEdits ?? {}), ...proposal.edits };
  if (!stage4ViewingMatches(proposal)) {
    discard('保存前に表示中の施策が切り替わったため、入力案を破棄しました。保存していません。');
    return;
  }
  const out = await planStore().update(actor, key, loaded.record.version, { userEdits, adopted: loaded.record.adopted });
  if (out.status === 'SAVED') {
    discard(
      `「${proposal.projectTitle}」の実行計画書に保存しました。${stage4ViewNote('STAGE4の画面で再読込すると、内容を確認できます。', 'この環境では計画書の画面が有効でないため、内容は画面では確認できません。')}`,
    );
    return;
  }
  if (out.status === 'CONFLICT') {
    discard('ほかで更新されたため保存しませんでした。保存済みの計画は変わっていません。計画書を開き直してから、もう一度指示してください。');
    return;
  }
  setError(SAVE_FAILED_MESSAGE);
}
