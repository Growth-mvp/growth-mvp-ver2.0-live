'use client';

import { create } from 'zustand';
import type { StoredFinancePlan } from '@/utils/stage6/financePlanSnapshot';
import type { Stage6InputField } from './stage6Input';

export type Stage6InputCommand = {
  companyId: string;
  strategyId: string;
  field: Stage6InputField;
  year?: number;
  beforeValue: number | null;
  value: number;
};

type WorkingPlan = { companyId: string; strategyId: string; snapshot: StoredFinancePlan };

type State = {
  workingPlan: WorkingPlan | null;
  setWorkingPlan: (plan: WorkingPlan) => void;
  clearWorkingPlan: (plan: WorkingPlan) => void;
  pending: Stage6InputCommand | null;
  setPending: (command: Stage6InputCommand) => void;
  clearPending: () => void;
};

export const useStage6CommandStore = create<State>()((set) => ({
  pending: null,
  workingPlan: null,
  setWorkingPlan: (workingPlan) => set({ workingPlan }),
  clearWorkingPlan: (plan) => set((state) => state.workingPlan === plan ? { workingPlan: null } : state),
  setPending: (pending) => set({ pending }),
  clearPending: () => set({ pending: null }),
}));

export function stage6InputSource(csv: unknown, companyId: string | null, strategyId: string | null): unknown {
  const plan = useStage6CommandStore.getState().workingPlan;
  return plan && plan.companyId === companyId && plan.strategyId === strategyId
    ? { financePlanAssumptions: plan.snapshot } : csv;
}
