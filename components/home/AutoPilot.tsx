'use client';

import { z, ZodError } from 'zod';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { approvedEvidence } from '@/lib/autofill/approvedEvidence';
import { applyPolicy } from '@/lib/autofill/management';
import { applyStage1Inputs } from '@/lib/autopilot/applyStage1';
import { canRunAutoPilot } from '@/lib/autopilot/permission';
import { officialUrlSchema, snapshotSchema, type Snapshot } from '@/lib/autopilot/schema';
import { runStage2WorkingDraft, type StageRequest } from '@/lib/autopilot/stage2WorkingDraft';
import { runStage3WorkingDraft, verifyStage3Adoption } from '@/lib/autopilot/stage3WorkingDraft';
import { applyGoals, goalFieldsSchema, initialGoalFields } from '@/lib/autopilot/goals';
import { documentInputs } from '@/lib/autopilot/documentInputs';
import { useAutofillStore } from '@/lib/autofill/autofillStore';
import { runDocumentFinance } from '@/lib/autofill/publicClient';
import { AutoPilotPlanSchema } from '@/lib/cascade/stage3StrategyBook';
import { plannedProjectIdOf } from '@/lib/cascade/stage3Confirm';
import { hasSubstantiveChapterOne, isSameStoryChapters, isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import { buildConfirmedDocumentEdits, buildStrategicAssumptions, findUnconfirmedChanges, mergeMidtermStrategyIntoDocumentEdits, resolveStrategicAssumptions, withMidtermSnapshot } from '@/lib/stage2/finalDocument';
import { useUserStore } from '@/store/userStore';
import { useStrategyStore } from '@/store/strategyStore';
import { supabase } from '@/utils/supabase/client';

const stages = [
  { name: '企業価値分析', href: '/stage1' },
  { name: '全社戦略', href: '/stage2' },
  { name: '部門戦略', href: '/cascade' },
  { name: '実行計画', href: '/okr#autopilot-execution-plans' },
];

export default function AutoPilot() {
  const companyId = useUserStore((state) => state.companyId);
  const userId = useUserStore((state) => state.user?.id);
  const role = useUserStore((state) => state.role);
  const verified = useUserStore((state) => state.membershipVerified);
  const strategyId = useStrategyStore((state) => state.strategyId);
  const strategyCompany = useStrategyStore((state) => state.companyId);
  if (process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED !== 'true' || !verified || !companyId || !userId ||
      !strategyId || strategyCompany !== companyId || !canRunAutoPilot(role)) return null;
  return <WorkingDraftPanel key={`${userId}:${companyId}:${strategyId}`} companyId={companyId} strategyId={strategyId} userId={userId} />;
}

function WorkingDraftPanel({ companyId, strategyId, userId }: { companyId: string; strategyId: string; userId: string }) {
  const [open, setOpen] = useState(false);
  const [showForm, setShowForm] = useState(true);
  const [progress, setProgress] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [stoppedAt, setStoppedAt] = useState(0);
  const [detail, setDetail] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [message, setMessage] = useState('');
  const [notices, setNotices] = useState<string[]>([]);
  const [companyName, setCompanyName] = useState('');
  const [officialUrl, setOfficialUrl] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [goals, setGoals] = useState(() => initialGoalFields(useStrategyStore.getState().companyTargets ?? []));
  const registeredName = useStrategyStore((state) => state.companyName?.trim());
  const requestInFlight = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const openedBefore = useRef(false);
  const launch = useRef<HTMLButtonElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState(false);
  const submitButton = useRef<HTMLButtonElement>(null);
  const confirmBack = useRef<HTMLButtonElement>(null);

  useEffect(() => () => requestInFlight.current?.abort(), []);
  useEffect(() => { if (confirming) confirmBack.current?.focus(); }, [confirming]);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    return () => launch.current?.focus();
  }, [open]);

  function inputProblem(): string | null {
    const name = (registeredName || companyName.trim());
    if (!name || name.length > 180) return '会社名を入力してください。';
    if (!goalFieldsSchema.safeParse(goals).success) return '目標年度・売上高・営業利益を入力してください。';
    if (officialUrl.trim() && !officialUrlSchema.safeParse(officialUrl).success) return '会社の公式サイトをHTTPSのURLで入力してください。';
    if (files.some((file) => file.size > 20 * 1024 * 1024)) return '1ファイル20MB以内の資料を選択してください。';
    return null;
  }

  function requestStart(event: FormEvent) {
    event.preventDefault();
    if (requestInFlight.current) return;
    setMessage('');
    setConfirming(true);
  }

  function confirmStart() {
    setConfirming(false);
    const problem = inputProblem();
    if (problem) {
      setMessage(problem);
      submitButton.current?.focus();
      return;
    }
    void start();
  }

  function closeConfirm() {
    setConfirming(false);
    submitButton.current?.focus();
  }

  function closePanel() {
    setConfirming(false);
    setOpen(false);
  }

  async function start(event?: FormEvent) {
    event?.preventDefault();
    if (requestInFlight.current) return;
    const problem = inputProblem();
    if (problem) { setMessage(problem); return; }
    const yearAndGoals = goalFieldsSchema.safeParse(goals);
    const site = officialUrl.trim() ? officialUrlSchema.safeParse(officialUrl) : undefined;
    if (!yearAndGoals.success || (site && !site.success)) return;
    const name = (registeredName || companyName.trim());
    const controller = new AbortController();
    requestInFlight.current = controller;
    const scope = { companyId, strategyId };
    setShowForm(false);
    setMessage('');
    setNotices([]);
    setCompleted(0);
    setStoppedAt(0);
    setSnapshot(undefined);
    let activeStage = 1;
    const advance = (stage: number, label: string) => {
      activeStage = stage;
      setProgress(stage);
      setDetail(label);
    };
    advance(1, '会社情報・財務実績を確認中');

    function current() {
      controller.signal.throwIfAborted();
      const user = useUserStore.getState();
      const state = useStrategyStore.getState();
      if (!user.membershipVerified || !canRunAutoPilot(user.role) ||
          user.user?.id !== userId || user.companyId !== companyId || state.companyId !== companyId || state.strategyId !== strategyId) {
        throw new Error('選択中の会社、戦略または編集権限が変わりました。');
      }
      return state;
    }

    const accessToken = async () => {
      current();
      const { data } = await supabase.auth.getSession();
      if (!data.session || data.session.user.id !== userId) throw new Error('再ログインしてください。');
      current();
      return data.session.access_token;
    };
    const request: StageRequest = async (path, options = {}) => {
      const token = await accessToken();
      const response = await fetch(path, {
        method: options.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
        cache: 'no-store',
      });
      const result = await response.json().catch(() => null);
      current();
      if (!response.ok) {
        if (response.status === 429) throw new Error('呼び出し上限に達しました。時間をおいて再開してください。');
        if (response.status === 409) {
          if (path === '/api/autopilot/execution' && typeof result?.error === 'string') {
            throw new Error(result.error);
          }
          throw new Error('処理中に保存内容が更新されました。再読み込みしてから再開してください。');
        }
        if (result?.code === 'cascade_quality_review_failed' && typeof result.deptName === 'string') {
          const reasons = Array.isArray(result.issues) ? result.issues.filter((item: unknown): item is string =>
            typeof item === 'string' && /^(?:(?:theme_design|slot_\d+): )?[a-z0-9_]+(?::[a-z_]+)?(?:,[a-z0-9_]+)*$/u.test(item)).slice(0, 5) : [];
          const phase = reasons.some((item: string) => item.startsWith('theme_design:')) ? 'テーマ設計' : '施策・KPIの検証';
          const codes = reasons.length ? `（${reasons.join('、')}）` : '';
          throw new Error(`${result.deptName}の${phase}で停止しました${codes}。保存済みの部門案から再開できます。`);
        }
        if (result?.status === 'BLOCKED' && Array.isArray(result.blockers)) {
          const blockers = result.blockers.filter((item: unknown): item is string => typeof item === 'string').slice(0, 8);
          throw new Error(blockers.length
            ? `実行開始条件を満たしていません：${blockers.join('、')}`
            : '実行開始条件を満たしていません。STAGE4の計画書を確認してください。');
        }
        throw new Error(typeof result?.error === 'string' ? result.error : 'たたき台を作成できませんでした。');
      }
      return result;
    };
    const save = async (reason: string) => {
      const result = await current().saveStrategyData({ reason, conflictRetry: false });
      if (!result.ok) throw new Error('入力内容を保存できませんでした。画面の保存状態を確認してください。');
      current();
    };
    const loadStage1 = async (checkOnly = false) => {
      const response = await request('/api/autopilot', { method: 'POST', body: {
        ...scope, step: 'stage1', checkOnly,
        officialUrl: !checkOnly && site?.success ? site.data : undefined,
      } });
      return z.object({ snapshot: snapshotSchema }).parse(response).snapshot;
    };

    try {
      const first = current();
      if (first.dirty) throw new Error('「全体保存」で編集中の内容を保存してから再開してください。');
      const needsCompanyName = !first.companyName?.trim();
      const priorGoals = first.companyTargets ?? [];
      const nextGoals = applyGoals(priorGoals, yearAndGoals.data);
      const goalsChanged = nextGoals.some((target, index) => target !== priorGoals[index]);
      if (needsCompanyName) first.setProfile({ companyName: name });
      if (goalsChanged) first.setCompanyTargets(nextGoals);
      if (needsCompanyName || goalsChanged) await save('stage2:autopilot-goals');


      let inputsChanged = needsCompanyName || goalsChanged;
      let documentBusiness:NonNullable<Snapshot['publicData']>['business']=null;
      if (files.length) {
        setDetail('添付資料を読み取り中');
        const baseline=await loadStage1(true);
        const before = current();
        const token = await accessToken();
        const result = await runDocumentFinance({
          companyId, strategyId, files, autoPilotCompany: name, token, signal: controller.signal,
        }).catch(() => ({
          status: 'NOT_CONFIRMED' as const,
          message: '添付資料を読み取れませんでした。公開情報と登録済みデータで続けます。',
        }));
        const after = current();
        if (after.dirty || after.revision !== before.revision || after.version !== before.version) {
          throw new Error('資料の読み取り中に会社情報が変わりました。再開してください。');
        }
        function holdForReview(candidate:import('@/lib/autofill/publicCandidate').PublicCandidate){
          const inbox=useAutofillStore.getState();
          if(inbox.pending) {
            setNotices(prev=>[...prev,'未確認の資料があります。既存候補を確認後、STAGE1で資料を再取得してください。']);
            return;
          }
          inbox.setPending({companyId,strategyId,candidate,fetchedAt:new Date().toISOString()});
          setNotices(prev=>[...prev,'添付資料の要確認項目をSTAGE1に残しました。画面の再読み込み前に確認してください。']);
        }
        if ('review' in result && result.review) holdForReview(result.review);
        let attached:Snapshot|undefined;
        if(result.status==='FOUND') {
          try { attached=documentInputs(baseline,result.candidate); }
          catch { if(!result.review) holdForReview(result.candidate); }
        } else {
          setNotices((existing) => [...existing, result.message]);
        }
        if (attached) {
          const outcome = applyStage1Inputs(after, attached);
          if (outcome === 'source_changed') throw new Error('会社情報が変わりました。再読み込みしてから再開してください。');
          if(result.status==='FOUND'&&outcome==='applied') after.recordIntakeSources?.(approvedEvidence(result.candidate,after,current()));
          const policyChanged=applyPolicy(after,attached.stage1Inputs?.policy);
          if (outcome === 'applied'||policyChanged) {
            inputsChanged = true;
            await save('stage1:autopilot-document-input');

          }
          if (attached.publicData?.business) {
            documentBusiness=attached.publicData.business;
          }
        }
      }
      const initial = await loadStage1();
      setSnapshot(initial);
      setNotices(prev=>[...prev,...initial.publicData?.notices??[]]);
      const state = current();
      if (state.dirty) throw new Error('「全体保存」で編集中の内容を保存してから再開してください。');
      let checked = initial;
      let evidence = initial.publicData;
      if(documentBusiness) evidence={companyName:name,financials:null,notices:[],...evidence,business:documentBusiness};
      const applied = applyStage1Inputs(state, initial);
      if (applied === 'source_changed') throw new Error('会社情報が変わりました。再読み込みしてから再開してください。');
      const policyChanged=applyPolicy(state,initial.stage1Inputs?.policy);
      if (applied === 'applied'||policyChanged) {
        inputsChanged = true;
        await save('stage1:autopilot-public-input');
        checked = await loadStage1(true);
      }
      if (checked.suggestedFinancialIssue) {
        const after = current();
        if (after.dirty || (checked.baseRevision !== undefined && after.revision !== checked.baseRevision)) {
          throw new Error('STAGE1が編集されました。保存後に再開してください。');
        }
        const existing = after.stage1Issues ?? [];
        if (existing.length < 5) {
          inputsChanged = true;
          after.setStage1Issues([...existing, checked.suggestedFinancialIssue]);
          await save('stage1:autopilot-financial-issue');
          checked = await loadStage1(true);
        }
      }
      setSnapshot(checked);
      setNotices((existing) => [...new Set([
        ...existing.filter((notice) => notice !== '報告セグメントの名称を確認できませんでした。' || !checked.segments.length),
        ...checked.missing.filter((notice) => notice.startsWith('事業内容') || notice.startsWith('事業別の')),
      ])]);
      if (checked.stage1Blockers?.length || !checked.registeredIssues.length) {
        throw new Error('STAGE1の論点が通常画面に保存されていません。財務実績と論点を確認してください。');
      }
      setCompleted(1);
      advance(2, '保存済みの全社戦略案を確認中');

      const run = { current, request, save, detail: setDetail };
      const handoff = await runStage2WorkingDraft(run, { ...checked, publicData: evidence }, inputsChanged);
      const stage2State = current();
      const confirmedStory = stage2State.finalStoryDraft;
      if (!isValidFinalStoryDraft(confirmedStory) || !hasSubstantiveChapterOne(confirmedStory[0].body) || !handoff?.bridge) {
        throw new Error('STAGE2の最終戦略案とSTAGE3への引き渡しを確認できませんでした。');
      }
      const hasConfirmedDocument = (
        story: unknown,
        edited: typeof stage2State.finalStoryEdited,
        edits: typeof stage2State.stage2FinalDocumentEdits,
        midtermStrategy: typeof stage2State.midtermStrategy,
        aiGeneratedConclusion: typeof stage2State.stage2FinalGeneratedConclusion,
      ) =>
        isSameStoryChapters(story, confirmedStory) &&
        !edits?.generation?.pending && edits?.generation?.id === stage2State.stage2FinalDocumentEdits?.generation?.id &&
        !!edits?.confirmed?.confirmedAt && !!edits.confirmed.assumptions && !edits.draftChangedAt &&
        !Object.values(findUnconfirmedChanges({
          finalStoryFinal: confirmedStory, finalStoryEdited: edited, edits, midtermStrategy, aiGeneratedConclusion,
        })).some(Boolean);
      const alreadyConfirmed = hasConfirmedDocument(
        stage2State.finalStoryFinal, stage2State.finalStoryEdited, stage2State.stage2FinalDocumentEdits,
        stage2State.midtermStrategy, stage2State.stage2FinalGeneratedConclusion,
      ) && JSON.stringify(stage2State.stage3_strategy_bridge) === JSON.stringify(handoff.bridge);
      if (!alreadyConfirmed) {
        const edits = stage2State.stage2FinalDocumentEdits;
        const confirmedDocumentEdits = buildConfirmedDocumentEdits({
          edits,
          aiGeneratedConclusion: stage2State.stage2FinalGeneratedConclusion,
          assumptions: resolveStrategicAssumptions(edits?.assumptions, buildStrategicAssumptions({
            swotSuggestions: stage2State.swotSuggestions,
            swotData: {
              strengths: [stage2State.strength], weaknesses: [stage2State.weakness],
              opportunities: [stage2State.opportunity], threats: [stage2State.threat],
            },
            midtermStrategy: edits?.generation ? edits.midtermStrategy : stage2State.midtermStrategy,
          })),
          confirmedAt: new Date().toISOString(),
        });
        useStrategyStore.setState((state) => ({
          ...state,
          finalStoryFinal: confirmedStory,
          finalStoryEdited: confirmedStory,
          finalStory: confirmedStory,
          stage3_strategy_bridge: handoff.bridge,
          stage2FinalDocumentEdits: withMidtermSnapshot(confirmedDocumentEdits, state.midtermStrategy),
          midtermStrategy: mergeMidtermStrategyIntoDocumentEdits(confirmedDocumentEdits, state.midtermStrategy)?.midtermStrategy ?? state.midtermStrategy,
          dirty: true,
          version: (state.version ?? 0) + 1,
        }));
        await save('stage2:confirmAndBridge');
      }
      // Use a fresh read through the same store restore path as the regular STAGE screens.
      await current().refetchFromServer();
      const confirmedStage2 = current();
      const issueStillVisible = checked.registeredIssues.some((savedIssue) =>
        confirmedStage2.stage1Issues?.some((issue) => issue.title === savedIssue.title && issue.description === savedIssue.description));
      if (!confirmedStage2.restoreReady || !issueStillVisible) {
        activeStage = 1;
        setCompleted(0);
        throw new Error('再読み込み後のSTAGE1で論点を確認できませんでした。');
      }
      if (!hasConfirmedDocument(
        confirmedStage2.finalStoryFinal, confirmedStage2.finalStoryEdited, confirmedStage2.stage2FinalDocumentEdits,
        confirmedStage2.midtermStrategy, confirmedStage2.stage2FinalGeneratedConclusion,
      ) || !confirmedStage2.stage3_strategy_bridge || confirmedStage2.stage3_strategy_bridge.generatedAt !== handoff.bridge.generatedAt) {
        throw new Error('STAGE2の確定保存を確認できませんでした。STAGE3には進みません。');
      }
      setCompleted(2);
      advance(3, '部門間の役割・施策案をまとめて確定中');
      const departmentDraft = await runStage3WorkingDraft(run);

      if (!departmentDraft?.newProjects.length) throw new Error('部門戦略案に、実行計画を作成できる未採用の施策案がありません。');
      const projectIds = new Map<string, string>();
      const pendingCandidateIds: string[] = [];
      const loadPlan = async (projectId: string) => {
        const query = new URLSearchParams({ ...scope, projectId });
        return z.object({ status: z.literal('FOUND'), record: z.object({
          version: z.number().int().positive(),
          startInfo: z.unknown().nullable().optional(),
        }) }).safeParse(await request(`/api/stage4/plan-documents?${query}`));
      };
      advance(4, '実行計画案を作成中');
      for (const [index, { candidateId, project }] of departmentDraft.newProjects.entries()) {
        setDetail(`実行計画を確認中（${index + 1}/${departmentDraft.newProjects.length}）`);
        const response = z.union([
          z.object({ existingProjectId: z.string().min(1) }),
          z.object({ plan: AutoPilotPlanSchema }),
        ]).parse(await request('/api/autopilot/execution', { method: 'POST', body: {
          ...scope, draftId: departmentDraft.draftId, candidateId,
        } }));
        if ('existingProjectId' in response) {
          const existing = await loadPlan(response.existingProjectId);
          if (!existing.success) {
            throw new Error(`「${project.title}」は確定済みですが、正式な実行計画書を確認できませんでした。`);
          }
          projectIds.set(candidateId, response.existingProjectId);
        } else {
          projectIds.set(candidateId, plannedProjectIdOf(candidateId));
          pendingCandidateIds.push(candidateId);
        }
      }
      if (pendingCandidateIds.length) {
        setDetail('部門戦略と実行計画を正式データに保存中');
        const adoption = await request('/api/autopilot/adopt', { method: 'POST', body: {
          ...scope, draftId: departmentDraft.draftId, candidateIds: pendingCandidateIds,
        } });
        const adoptedCount = z.object({ count: z.number().int().min(1) }).parse(adoption).count;
        if (adoptedCount !== pendingCandidateIds.length) {
          throw new Error('STAGE3の部門戦略・施策案がすべて確定されたことを確認できませんでした。');
        }
      }
      const readBack = await verifyStage3Adoption(run, scope, departmentDraft.newProjects.map(({ candidateId }) => candidateId));
      if (readBack.unconfirmed.length || readBack.unapplied.length) {
        activeStage = 3;
        setDetail('部門戦略書の確定を確認中');
        const parts = [
          readBack.unconfirmed.length ? `確定を確認できない事業・部門：${readBack.unconfirmed.join('、')}` : '',
          readBack.unapplied.length ? `採用を確認できない施策案：${readBack.unapplied.length}件` : '',
        ].filter(Boolean);
        throw new Error(`STAGE3の保存を戦略書で確認できませんでした。${parts.join('。')}。STAGE4は開始していません。`);
      }
      setCompleted(3);

      let alreadyStarted = 0;
      let newlyStarted = 0;
      for (const [index, { candidateId, project }] of departmentDraft.newProjects.entries()) {
        setDetail(`実行計画を開始中（${index + 1}/${departmentDraft.newProjects.length}）`);
        const projectId = projectIds.get(candidateId);
        if (!projectId) throw new Error(`「${project.title}」のプロジェクトを確認できませんでした。`);
        const loadedPlan = await loadPlan(projectId);
        if (!loadedPlan.success) throw new Error(`「${project.title}」の実行計画書を確認できませんでした。`);
        if (loadedPlan.data.record.startInfo) {
          alreadyStarted += 1;
          continue;
        }
        const started = await request('/api/stage4/plan-documents/transition', { method: 'POST', body: {
          ...scope, projectId, expectedVersion: loadedPlan.data.record.version, action: 'START',
        } });
        const result = z.object({ status: z.string(), record: z.object({ startInfo: z.unknown().nullable().optional() }).passthrough(), blockers: z.array(z.string()).optional() }).safeParse(started);
        if (!result.success || result.data.status !== 'OK' || !result.data.record.startInfo) {
          const blockers = result.success ? result.data.blockers ?? [] : [];
          throw new Error(blockers.length
            ? `「${project.title}」は実行開始条件を満たしていません：${blockers.join('、')}`
            : `「${project.title}」の実行開始を保存できませんでした。STAGE4の状態を確認して再開してください。`);
        }
        newlyStarted += 1;
      }
      setDetail('通常画面に最新の計画を反映中');
      if (current().dirty) {
        throw new Error('実行は開始済みです。編集中の内容を保存し、画面を再読み込みしてください。');
      }
      await current().refetchFromServer();
      const refreshed = current();
      const visibleProjectIds = new Set(
        (refreshed.departments ?? []).flatMap((department) =>
          (department.projects ?? []).map((project) => String(project.id))),
      );
      if (!refreshed.restoreReady || [...projectIds.values()].some((projectId) => !visibleProjectIds.has(projectId))) {
        throw new Error('実行は開始済みですが、通常画面への反映を確認できませんでした。画面を再読み込みしてから再開してください。');
      }
      setCompleted(4);
      setMessage(newlyStarted === 0 && pendingCandidateIds.length === 0
        ? `すでに開始済みの状態を確認しました。新規作成 0件、開始済みの既存計画 ${alreadyStarted}件です。`
        : `STAGE1〜4の通常画面に保存しました。新規作成 ${pendingCandidateIds.length}件、実行の新規開始 ${newlyStarted}件、開始済みの既存計画 ${alreadyStarted}件です。STAGE5で進捗を登録できます。`);
    } catch (error) {
      setStoppedAt(activeStage);
      setMessage(controller.signal.aborted ? '作成を中断しました。' :
        error instanceof ZodError ? '応答の形式を確認できませんでした。保存済みの内容から再開できます。' :
        error instanceof Error ? error.message : 'たたき台の作成を続けられませんでした。');
    } finally {
      if (requestInFlight.current === controller) {
        requestInFlight.current = null;
        setProgress(0);
      }
    }
  }

  function openPanel() {
    if (!openedBefore.current) {
      setGoals(initialGoalFields(useStrategyStore.getState().companyTargets ?? []));
      openedBefore.current = true;
    }
    setOpen(true);
  }
  const primary = 'rounded-lg bg-[#30569e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#264780]';
  const field = 'mt-1.5 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-sm text-zinc-900';
  return (
    <>
      <button type="button" ref={launch} className={primary} onClick={openPanel} aria-haspopup="dialog">
        AutoPilotで一括作成{progress ? '（実行中）' : ''}
      </button>
      {open && (
        <dialog ref={dialog} aria-labelledby="autopilot-title" className="m-auto max-h-[90dvh] w-[min(92vw,38rem)] overflow-y-auto rounded-2xl p-0 text-zinc-900 shadow-2xl backdrop:bg-zinc-950/45"
          onCancel={(event) => {
            event.preventDefault();
            if (confirming) { closeConfirm(); return; }
            closePanel();
          }}>
          <div className="border-b border-zinc-200 px-6 py-4 flex items-center justify-between">
            <h2 id="autopilot-title" className="text-lg font-semibold">AutoPilotで一括作成</h2>
            <button type="button" className="rounded px-2 py-1 text-sm text-zinc-600 hover:bg-zinc-100" onClick={closePanel}>閉じる</button>
          </div>
          {showForm ? (
            <form onSubmit={requestStart} noValidate className="space-y-5 p-6">
              <label className="block text-sm font-medium">対象企業
                <input className={field} value={registeredName || companyName} readOnly={!!registeredName} required maxLength={180}
                  onChange={(event) => setCompanyName(event.target.value)} />
              </label>
              <fieldset>
                <legend className="text-sm font-semibold">業績目標</legend>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  <label className="text-sm">目標年度
                    <input className={field} required inputMode="numeric" placeholder="2029" value={goals.year}
                      onChange={(e) => setGoals({ ...goals, year: e.target.value })} />
                  </label>
                  <label className="text-sm">売上高（百万円）
                    <input className={field} required inputMode="decimal" value={goals.revenue}
                      onChange={(e) => setGoals({ ...goals, revenue: e.target.value })} />
                  </label>
                  <label className="text-sm">営業利益（百万円）
                    <input className={field} required inputMode="decimal" value={goals.operatingProfit}
                      onChange={(e) => setGoals({ ...goals, operatingProfit: e.target.value })} />
                  </label>
                </div>
              </fieldset>
              <details className="rounded-xl border border-zinc-200 p-4">
                <summary className="cursor-pointer text-sm font-medium">参考資料を追加（任意）</summary>
                <label className="mt-3 block text-sm">公式サイトURL
                  <input className={field} type="url" placeholder="https://" value={officialUrl} maxLength={2048}
                    onChange={(e) => setOfficialUrl(e.target.value)} />
                </label>
                <label className="mt-3 block text-sm">会社案内・決算資料（PDF・Excel・CSV）
                  <input ref={filePicker} className={field} type="file" multiple accept=".pdf,.xlsx,.xls,.csv"
                    onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
                </label>
                {!!files.length && <p className="mt-2 text-xs text-zinc-600">{files.map((file) => file.name).join('、')}</p>}
                {files.length > 0 && <button type="button" className="mt-2 text-xs underline" onClick={() => { if (filePicker.current) filePicker.current.value = ''; setFiles([]); }}>添付を解除</button>}
              </details>
              {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
              <div className="relative flex justify-end">
                {confirming && (
                  <div role="dialog" aria-labelledby="autopilot-confirm-title"
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') return;
                      event.preventDefault();
                      event.stopPropagation();
                      closeConfirm();
                    }}
                    className="absolute bottom-full right-0 z-10 mb-3 w-[min(20rem,calc(100vw-4rem))] rounded-xl border border-zinc-300 bg-white p-4 text-sm leading-6 text-zinc-800 shadow-xl">
                    <p id="autopilot-confirm-title">手動で完了済みでも、戦略の再生成や新しい計画の追加・開始が起こる場合があります。STAGE1〜6まで手動で完了した会社では実行しないでください。</p>
                    <div className="mt-3 flex justify-end gap-2">
                      <button ref={confirmBack} type="button" className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50" onClick={closeConfirm}>戻る</button>
                      <button type="button" className={primary} onClick={confirmStart}>理解して開始</button>
                    </div>
                    <span aria-hidden="true" className="absolute -bottom-1.5 right-6 h-3 w-3 rotate-45 border-b border-r border-zinc-300 bg-white" />
                  </div>
                )}
                <button ref={submitButton} type="submit" className={primary}>一括作成を開始</button>
              </div>
            </form>
          ) : (
            <div className="space-y-4 p-6">
              <ol className="divide-y divide-zinc-100" aria-label="進行状況">
                {stages.map(({ name, href }, index) => {
                  const stage = index + 1;
                  return (
                    <li key={href} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-sm">
                      {!progress && (completed >= stage || (stoppedAt === stage && stage < 4)) ? <Link href={href} className="text-blue-700 underline">STAGE{stage} {name}</Link> : <span>STAGE{stage} {name}</span>}
                      <span className="font-medium text-zinc-600">{completed >= stage ? '保存済み' : progress === stage ? '実行中' : stoppedAt === stage ? '停止' : '待機中'}</span>
                    </li>
                  );
                })}
              </ol>
              {!progress && stoppedAt > 0 && detail && (
                <p className="text-xs text-zinc-600">停止した処理　{detail.replace(/中$/u, '')}</p>
              )}
              <p role="status" className="text-sm">{progress ? detail : message}</p>
              {progress > 0 && <p className="text-xs text-zinc-600">このページを開いている間は、モーダルを閉じても作成が続きます。</p>}
              {!progress && !!snapshot?.stage1Blockers?.length && stoppedAt === 1 && (
                <ul aria-label="STAGE1で確認が必要な項目" className="list-disc space-y-1 pl-5 text-sm">
                  {snapshot.stage1Blockers.map((item) => <li key={item}>{item}</li>)}
                </ul>
              )}
              {!!notices.length && <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-600">{notices.map((notice) => <li key={notice}>{notice}</li>)}</ul>}
              <div className="flex flex-wrap justify-end gap-2">
                {progress > 0 ? (
                  <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => requestInFlight.current?.abort()}>中断する</button>
                ) : (
                  <>
                    <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => { setMessage(''); setShowForm(true); }}>入力に戻る</button>
                    {completed < 4 && <button type="button" className={primary} onClick={() => void start()}>再開する</button>}
                  </>
                )}
              </div>
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
