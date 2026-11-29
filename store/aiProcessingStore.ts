import { create } from 'zustand';

export type AiProcessTask = { id: string; kind: string; label: string; startedAt: number };

type AiProcessingState = {
  tasks: AiProcessTask[];
  begin: (kind: string, label: string) => string;
  end: (id: string) => void;
};

let sequence = 0;

/** 実行中のAI処理の一覧。処理ごとにIDで管理し、1つの終了が他の処理の表示を消さないようにする（サーバーへは送らない） */
export const useAiProcessingStore = create<AiProcessingState>((set) => ({
  tasks: [],
  begin: (kind, label) => {
    sequence += 1;
    const id = `ai-process-${sequence}`;
    set((s) => ({ tasks: [...s.tasks, { id, kind, label, startedAt: Date.now() }] }));
    return id;
  },
  end: (id) => set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) })),
}));

export function beginAiProcess(kind: string, label: string): string {
  return useAiProcessingStore.getState().begin(kind, label);
}

export function endAiProcess(id: string): void {
  useAiProcessingStore.getState().end(id);
}
