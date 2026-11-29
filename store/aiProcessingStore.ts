import { create } from 'zustand';

/** generate: 生成・取得　analyze: 分析・検証（球体の脈動）　export: PDF等の出力（球体は動かさない） */
export type AiProcessMode = 'generate' | 'analyze' | 'export';

export type AiProcessTask = { id: string; kind: string; label: string; mode: AiProcessMode; startedAt: number };

export type AiProcessOutcome = 'ok' | 'error';

/** 期限までに終了が届かなかった処理。完了ではないため、確認を促す表示だけを残す */
export type AiStalledNotice = { id: string; kind: string; label: string; at: number };

const DONE_MS = 1500;
const MAX_TASK_MS = 5 * 60 * 1000;

type AiProcessingState = {
  tasks: AiProcessTask[];
  stalled: AiStalledNotice[];
  /** 全ての処理が成功で終わった時刻（完了表示の間だけ値を持つ） */
  doneAt: number | null;
  begin: (kind: string, label: string, mode?: AiProcessMode) => string;
  end: (id: string, outcome?: AiProcessOutcome) => void;
  dismissStalled: (id: string) => void;
  clear: () => void;
};

let sequence = 0;
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
let doneTimer: ReturnType<typeof setTimeout> | null = null;

function cancelExpiry(id: string) {
  const timer = expiryTimers.get(id);
  if (timer) clearTimeout(timer);
  expiryTimers.delete(id);
}

/** 実行中のAI処理の一覧。処理ごとにIDで管理し、1つの終了が他の処理の表示を消さないようにする（サーバーへは送らない） */
export const useAiProcessingStore = create<AiProcessingState>((set, get) => ({
  tasks: [],
  stalled: [],
  doneAt: null,
  begin: (kind, label, mode = 'generate') => {
    sequence += 1;
    const id = `ai-process-${sequence}`;
    set((s) => ({ tasks: [...s.tasks, { id, kind, label, mode, startedAt: Date.now() }] }));
    // 終了が届かない処理（異常終了や応答なし）は、完了とみなさず確認を促す表示に切り替える
    expiryTimers.set(
      id,
      setTimeout(() => {
        expiryTimers.delete(id);
        const task = get().tasks.find((t) => t.id === id);
        if (!task) return;
        set((s) => ({
          tasks: s.tasks.filter((t) => t.id !== id),
          stalled: [...s.stalled, { id, kind: task.kind, label: task.label, at: Date.now() }],
        }));
      }, MAX_TASK_MS),
    );
    return id;
  },
  end: (id, outcome = 'ok') => {
    if (!get().tasks.some((t) => t.id === id)) return;
    cancelExpiry(id);
    const remaining = get().tasks.filter((t) => t.id !== id);
    if (remaining.length > 0 || outcome !== 'ok') {
      set({ tasks: remaining, doneAt: remaining.length > 0 ? get().doneAt : null });
      return;
    }
    if (doneTimer) clearTimeout(doneTimer);
    const at = Date.now();
    doneTimer = setTimeout(() => {
      doneTimer = null;
      set((s) => (s.doneAt === at ? { doneAt: null } : {}));
    }, DONE_MS);
    set({ tasks: remaining, doneAt: at });
  },
  dismissStalled: (id) => set((s) => ({ stalled: s.stalled.filter((n) => n.id !== id) })),
  clear: () => {
    expiryTimers.forEach((_, id) => cancelExpiry(id));
    if (doneTimer) clearTimeout(doneTimer);
    doneTimer = null;
    set({ tasks: [], stalled: [], doneAt: null });
  },
}));

export function beginAiProcess(kind: string, label: string, mode?: AiProcessMode): string {
  return useAiProcessingStore.getState().begin(kind, label, mode);
}

export function endAiProcess(id: string, outcome?: AiProcessOutcome): void {
  useAiProcessingStore.getState().end(id, outcome);
}

export function clearAiProcesses(): void {
  useAiProcessingStore.getState().clear();
}

/** 非同期の処理を、表示の開始と終了で包む。失敗は呼び出し元へそのまま投げ直す。isFailure が true を返す結果は失敗として扱う */
export async function runAiProcess<T>(
  task: { kind: string; label: string; mode?: AiProcessMode },
  run: () => Promise<T>,
  isFailure?: (result: T) => boolean,
): Promise<T> {
  const id = beginAiProcess(task.kind, task.label, task.mode);
  try {
    const result = await run();
    endAiProcess(id, isFailure?.(result) ? 'error' : 'ok');
    return result;
  } catch (error) {
    endAiProcess(id, 'error');
    throw error;
  }
}

/** 接頭辞（例：'stage2.'）に一致する処理のうち、最も新しいもの */
export function latestTaskWithPrefix(tasks: AiProcessTask[], prefix: string): AiProcessTask | null {
  for (let i = tasks.length - 1; i >= 0; i -= 1) {
    if (tasks[i].kind.startsWith(prefix)) return tasks[i];
  }
  return null;
}

/** 接頭辞に一致する確認待ちの処理のうち、最も新しいもの */
export function latestStalledWithPrefix(stalled: AiStalledNotice[], prefix: string): AiStalledNotice | null {
  for (let i = stalled.length - 1; i >= 0; i -= 1) {
    if (stalled[i].kind.startsWith(prefix)) return stalled[i];
  }
  return null;
}
