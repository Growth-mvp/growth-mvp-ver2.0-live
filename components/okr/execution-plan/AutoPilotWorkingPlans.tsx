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
      <h2 className="text-lg font-semibold">AutoPilotの実行計画案</h2>
      <p className="text-sm text-zinc-600">STAGE3の未採用施策に紐づく検討用の計画です。</p>
      {canAdopt && plans.length > 1 && (
        <button type="button" className="plan-btn-quiet" disabled={saving} onClick={() => void adopt(plans)}>
          全{plans.length}件を本採用
        </button>
      )}
      {message && <p role="alert" className="text-sm text-zinc-700">{message}</p>}
      {plans.map((plan) => (
        <details key={plan.candidateId} className="rounded-md border p-3">
          <summary className="cursor-pointer font-medium">{plan.departmentName} ／ {plan.projectTitle}</summary>
          {canAdopt && (
            <button type="button" className="plan-btn-quiet my-2" disabled={saving} onClick={() => void adopt([plan])}>
              この計画を本採用
            </button>
          )}
          <PlanDocument
            bundle={plan.bundle} readOnly showAdoption={false} persisted mode="read" committed={{}} draft={{}}
            adopted={false} adoptable={false} blockers={[]} notice={null}
            onEnterEdit={noop} onApply={noop} onDiscard={noop} onDraftChange={noop}
            onAdopt={noop} onUnadopt={noop} onOpenStart={noop}
          />
        </details>
      ))}
      <Link className="text-sm text-blue-700 underline" href="/cascade">STAGE3の施策案を確認する</Link>
    </section>
  );
}
