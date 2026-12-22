'use client';

import { z, ZodError } from 'zod';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { applyStage1Inputs } from '@/lib/autopilot/applyStage1';
import { snapshotSchema, type Snapshot } from '@/lib/autopilot/schema';
import { runStage2WorkingDraft, type StageRequest } from '@/lib/autopilot/stage2WorkingDraft';
import { runStage3WorkingDraft } from '@/lib/autopilot/stage3WorkingDraft';
import { AutoPilotPlanSchema } from '@/lib/cascade/stage3StrategyBook';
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
      !strategyId || strategyCompany !== companyId || (role !== 'admin' && role !== 'manager')) return null;
  return <WorkingDraftPanel key={`${userId}:${companyId}:${strategyId}`} companyId={companyId} strategyId={strategyId} userId={userId} />;
}

function WorkingDraftPanel({ companyId, strategyId, userId }: { companyId: string; strategyId: string; userId: string }) {
  const [progress, setProgress] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [message, setMessage] = useState('');
  const requestInFlight = useRef<AbortController | null>(null);

  useEffect(() => () => requestInFlight.current?.abort(), []);

  async function start() {
    if (requestInFlight.current) return;
    const controller = new AbortController();
    requestInFlight.current = controller;
    const scope = { companyId, strategyId };
    setMessage('');
    setCompleted(0);
    setSnapshot(undefined);
    setProgress(1);

    function current() {
      controller.signal.throwIfAborted();
      const user = useUserStore.getState();
      const state = useStrategyStore.getState();
      if (!user.membershipVerified || (user.role !== 'admin' && user.role !== 'manager') ||
          user.user?.id !== userId || user.companyId !== companyId || state.companyId !== companyId || state.strategyId !== strategyId) {
        throw new Error('選択中の会社、戦略または編集権限が変わりました。');
      }
      return state;
    }

    const request: StageRequest = async (path, options = {}) => {
      current();
      const { data } = await supabase.auth.getSession();
      if (!data.session || data.session.user.id !== userId) throw new Error('再ログインしてください。');
      current();
      const response = await fetch(path, {
        method: options.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
        cache: 'no-store',
      });
      const result = await response.json().catch(() => null);
      current();
      if (!response.ok) {
        if (response.status === 429) throw new Error('呼び出し上限に達しました。時間をおいて再開してください。');
        if (response.status === 409) throw new Error('処理中に保存内容が更新されました。再読み込みしてから再開してください。');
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
      const response = await request('/api/autopilot', { method: 'POST', body: { ...scope, step: 'stage1', checkOnly } });
      return z.object({ snapshot: snapshotSchema }).parse(response).snapshot;
    };

    try {
      const initial = await loadStage1();
      setSnapshot(initial);
      const state = current();
      const applied = applyStage1Inputs(state, initial);
      if (applied === 'source_changed') throw new Error('会社情報が変わりました。再読み込みしてから再開してください。');
      if (state.dirty) throw new Error('他の編集と一緒に「全体保存」し、AutoPilotを再開してください。');
      let checked = initial;
      if (applied === 'applied') {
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
          after.setStage1Issues([...existing, checked.suggestedFinancialIssue]);
          await save('stage1:autopilot-financial-issue');
          checked = await loadStage1(true);
        }
      }
      setSnapshot(checked);
      if (checked.stage1Blockers?.length) throw new Error('STAGE1の入力と論点を確認してください。');
      setCompleted(1);
      setProgress(2);

      const run = { current, request, save };
      await runStage2WorkingDraft(run, { ...checked, publicData: initial.publicData });
      setCompleted(2);
      setProgress(3);
      const departmentDraft = await runStage3WorkingDraft(run);
      setCompleted(3);

      if (!departmentDraft?.newProjects.length) throw new Error('部門戦略案に、実行計画を作成できる未採用の施策案がありません。');
      setProgress(4);
      for (const { candidateId } of departmentDraft.newProjects) {
        const plan = await request('/api/autopilot/execution', { method: 'POST', body: {
          ...scope, draftId: departmentDraft.draftId, candidateId,
        } });
        z.object({ plan: AutoPilotPlanSchema }).parse(plan);
      }
      setCompleted(4);
      setMessage('STAGE1〜4の各画面に、入力と検討用の案を保存しました。');
    } catch (error) {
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

  return (
    <section aria-labelledby="autopilot-title" className="mx-auto max-w-4xl rounded-2xl border border-zinc-200 bg-white px-5 py-4">
      <h2 id="autopilot-title" className="font-semibold">AutoPilot</h2>
      <p className="mb-3 text-sm text-zinc-600">公開資料と登録データをもとに、STAGE1〜4の各画面に検討用の案を作成します。</p>
      <div className="flex flex-wrap items-center gap-3">
        {progress ? (
          <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => requestInFlight.current?.abort()}>中断する</button>
        ) : (
          <button type="button" className="rounded-lg bg-[#30569e] px-4 py-2 text-sm font-medium text-white" onClick={() => void start()}>
            AutoPilotで一括作成
          </button>
        )}
        <p role="status" className="text-sm">{progress ? `STAGE${progress} ${stages[progress - 1].name}を作成中` : message}</p>
      </div>
      {progress > 0 && <p className="mt-2 text-xs text-zinc-600">処理が終わるまでこのタブを開いておいてください。</p>}
      {!progress && !!snapshot?.stage1Blockers?.length && (
        <ul aria-label="STAGE1で確認が必要な項目" className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {snapshot.stage1Blockers.map((item) => <li key={item}>{item}</li>)}
        </ul>
      )}
      {!progress && (snapshot || completed > 0) && (
        <nav aria-label="AutoPilotの保存先" className="mt-3 flex flex-wrap gap-3 text-sm">
          {stages.slice(0, completed === 3 ? 4 : Math.max(1, completed)).map(({ name, href }, index) => (
            <Link key={href} href={href} className="text-blue-700 underline">STAGE{index + 1} {name}</Link>
          ))}
        </nav>
      )}
    </section>
  );
}
