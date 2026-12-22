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
  const strategyCompany = useStrategyStore((state) => state.companyId);
  const strategyId = useStrategyStore((state) => state.strategyId);
  if (!memberReady || !companyId || companyId !== strategyCompany || !strategyId) return null;
  return <WorkingPlans key={`${companyId}:${strategyId}`} companyId={companyId} strategyId={strategyId} />;
}

function WorkingPlans({ companyId, strategyId }: { companyId: string; strategyId: string }) {
  const [plans, setPlans] = useState<WorkingPlan[]>([]);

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
      {plans.map((plan) => (
        <details key={plan.candidateId} className="rounded-md border p-3">
          <summary className="cursor-pointer font-medium">{plan.departmentName} ／ {plan.projectTitle}</summary>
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
