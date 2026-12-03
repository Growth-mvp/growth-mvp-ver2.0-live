/* 検証用：戦略データの部分保存（読み書き）。検証サーバーの隔離DBへ送る。実DBには接続しない。 */
import type { StrategyIo } from '@/lib/stage5/partialStrategyWrite';

export const strategyPartialIo: StrategyIo = {
  async read() {
    const res = await fetch('/__strategy');
    const json = (await res.json()) as { row: { id: string; revision: number; departments: unknown[] } | null };
    return { row: json.row, error: null };
  },
  async write({ rowId, expectedRevision, departments, actorId }) {
    const res = await fetch('/__strategy/write', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rowId, expectedRevision, departments, actorId }),
    });
    const json = (await res.json()) as { row?: { id: string; revision: number; departments: unknown[] }; error?: string };
    return json.row ? { row: json.row, error: null } : { row: null, error: json.error ?? 'write_failed' };
  },
};
