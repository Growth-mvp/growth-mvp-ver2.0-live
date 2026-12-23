'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { authFetchJson } from '@/utils/authFetch';
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import { AutoPilotPlanSchema, latestDraft, WorkspaceStateSchema } from '@/lib/cascade/stage3StrategyBook';
import PlanDocument from './PlanDocument';

type WorkingPlan = z.infer<typeof AutoPilotPlanSchema>;
const responseSchema = z.object({ state: WorkspaceStateSchema });
const noop = () => {};

export default function AutoPilotWorkingPlans() {
  const companyId = useUserStore((state) => state.companyId);
  const memberReady = useUserStore((state) => state.membershipVerified);
  const role = useUserStore((state) => state.role);
  const strategyCompany = useStrategyStore((state) => state.companyId);
  const strategyId = useStrategyStore((state) => state.strategyId);
  if (!memberReady || !companyId || companyId !== strategyCompany || !strategyId) return null;
  return <WorkingPlans key={`${companyId}:${strategyId}`} companyId={companyId} strategyId={strategyId}
    canAdopt={role === 'admin' || role === 'manager'} />;
}

function WorkingPlans({ companyId, strategyId, canAdopt }: { companyId: string; strategyId: string; canAdopt: boolean }) {
  const [plans, setPlans] = useState<WorkingPlan[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  async function adopt(selected: WorkingPlan[]) {
    if (!canAdopt || saving || !selected.length) return;
    if (useStrategyStore.getState().dirty) {
      setMessage('編集中の内容を保存してから採用してください。');
      return;
    }
    if (!window.confirm(`${selected.length}件を本採用し、開始前のプロジェクトとして登録しますか？`)) return;
    setSaving(true);
    setMessage('');
    try {
      await authFetchJson('/api/autopilot/adopt', {
        method: 'POST',
        json: { companyId, strategyId, draftId: selected[0].draftId, candidateIds: selected.map((plan) => plan.candidateId) },
      });
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '採用を保存できませんでした。');
      setSaving(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ companyId, strategyId });
    void authFetchJson<unknown>(`/api/stage3/strategy-book?${query}`, { signal: controller.signal, cache: 'no-store' })
      .then((response) => {
        const { state } = responseSchema.parse(response);
        const draft = latestDraft(state);
        if (!draft || controller.signal.aborted) return;
        const pending = new Set(state.projectSelections.filter(({ decision }) => decision === 'pending').map(({ candidateId }) => candidateId));
        setPlans((state.autoPilotPlans ?? []).filter((plan) => plan.draftId === draft.draftId &&
          pending.has(plan.candidateId) &&
          draft.newProjects.some((candidate) => candidate.candidateId === plan.candidateId &&
            JSON.stringify(candidate.project) === plan.candidateSignature)));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [companyId, strategyId]);

  if (!plans.length) return null;
  return (
    <section id="autopilot-execution-plans" className="scroll-mt-6 space-y-3 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">AutoPilotの実行計画案</h2>
          <p className="text-sm text-zinc-600">未採用の計画案 {plans.length}件</p>
        </div>
        {canAdopt && plans.length > 1 && (
          <button type="button" className="rounded-lg bg-blue-800 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-900 disabled:opacity-50" disabled={saving} onClick={() => void adopt(plans)}>
            全{plans.length}件を一括で本採用
          </button>
        )}
      </div>
      {saving && <p role="status" className="text-sm text-zinc-600">採用を保存中…</p>}
      {message && <p role="alert" className="text-sm text-zinc-700">{message}</p>}
      {plans.map((plan) => (
        <div key={plan.candidateId} className="rounded-lg border bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-xs font-medium text-zinc-600">{plan.departmentName}</p>
              <h3 className="break-words text-sm font-semibold text-zinc-900">{plan.projectTitle}</h3>
            </div>
            {canAdopt && (
              <button type="button" className="rounded-lg border border-blue-700 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-900 hover:bg-blue-100 disabled:opacity-50" disabled={saving} onClick={() => void adopt([plan])}>
                この計画を本採用
              </button>
            )}
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-blue-800">計画書の詳細</summary>
            <PlanDocument
              bundle={plan.bundle} readOnly showAdoption={false} persisted mode="read" committed={{}} draft={{}}
              adopted={false} adoptable={false} blockers={[]} notice={null}
              onEnterEdit={noop} onApply={noop} onDiscard={noop} onDraftChange={noop}
              onAdopt={noop} onUnadopt={noop} onOpenStart={noop}
            />
          </details>
        </div>
      ))}
      <Link className="text-sm text-blue-700 underline" href="/cascade">STAGE3の施策案を確認する</Link>
    </section>
  );
}
