/* eslint-disable @typescript-eslint/no-explicit-any -- 検証用のスタブ・検証用の読み込みで、本番の型を持たない */
/* 検証用：戦略データの店舗。経営課題は画面の入力欄の状態として持つ。
 * 保存（saveStrategyData）は、テスト用の保存先（検証サーバーの記録）へ送る。実DBには接続しない。 */
import { create } from 'zustand';

export const SAME_ITEM_CONFLICT_MESSAGE = '他のユーザーが同じ項目を更新しました。最新の内容を確認してから、もう一度保存してください。';

export const useStrategyStore = create<any>((set, get) => ({
  companyId: '00000000-0000-4000-8000-00000000c0de',
  strategyId: '00000000-0000-4000-8000-0000000057a1',
  companyName: 'テスト株式会社（架空）',
  revision: 1,
  dirty: false,
  saving: false,
  hydrated: true,
  loaded: true,
  restoreReady: true,
  boot: { isHydrated: true },
  __isFetchingFromServer: false,
  isRestoring: false,
  pendingCompanyId: null,
  stage1Issues: [],
  financePL: [],
  okrTargetScores: {},
  financeBS: [],
  segmentPL: {},
  segmentBS: {},
  departments: [],
  ceoIntent: '',
  mvv: {},
  swot: {},
  answers12: [],
  storyDraft: [],
  finalStory: [],
  setStage1Issues: (next: unknown[]) => set({ stage1Issues: next, dirty: true }),
  syncPartialSave: ({ departments, revision }: { departments: unknown[]; revision: number }) => set({ departments, revision }),
  saveStrategyData: async () => {
    const snapshot = { stage1Issues: get().stage1Issues };
    const res = await fetch('/__save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ snapshot, baseRevision: get().revision }),
    });
    const json = (await res.json()) as { ok: boolean; revision: number };
    if (json.ok) set({ dirty: false, revision: json.revision });
    return { ok: json.ok, revision: json.revision };
  },
}));

/* 検証用：テストから店舗の状態を読むための参照（本番の画面では使われない） */
if (typeof window !== "undefined") (window as any).__harnessStore = useStrategyStore;

let saveQueue: Promise<unknown> = Promise.resolve();

export function enqueueStrategySave<T>(save: () => Promise<T>): Promise<T> {
  const next = saveQueue.then(save);
  saveQueue = next.catch(() => undefined);
  return next;
}
