'use client';

import { create } from 'zustand';
import type { Stage6InputField } from './stage6Input';

export type Stage6InputCommand = {
  companyId: string;
  strategyId: string;
  field: Stage6InputField;
  year?: number;
  beforeValue: number | null;
  value: number;
};

type State = {
  pending: Stage6InputCommand | null;
  setPending: (command: Stage6InputCommand) => void;
  clearPending: () => void;
};

export const useStage6CommandStore = create<State>()((set) => ({
  pending: null,
  setPending: (pending) => set({ pending }),
  clearPending: () => set({ pending: null }),
}));
