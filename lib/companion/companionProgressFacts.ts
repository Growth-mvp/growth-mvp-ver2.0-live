/* 伴走の進行判定に使う、STAGE3・4の保存済みの状態（現行の保存先から読んだ値だけを扱う）。
 * 旧データ構造（planStatus・stage3_strategy_bridge など）は確定や開始の根拠にしない。 */

export type Stage3Status = 'unknown' | 'not_started' | 'in_progress' | 'confirmed';
export type Stage4Status = 'unknown' | 'not_started' | 'saved' | 'adopted' | 'started';

export type ProgressFacts = { stage3: Stage3Status; stage4: Stage4Status };

export type Stage3WorkspaceFact = { version: number; state: { status: string; confirmed?: unknown } };

export type Stage4PlanFact = { started: unknown; adopted: unknown; start_info?: unknown };

export function stage3StatusOf(ws: Stage3WorkspaceFact): Stage3Status {
  if (ws.state.status === 'confirmed' && ws.state.confirmed != null) return 'confirmed';
  return ws.version > 0 ? 'in_progress' : 'not_started';
}

export function stage4StatusOf(rows: ReadonlyArray<Stage4PlanFact>): Stage4Status {
  if (rows.some((r) => r.started === true && r.start_info != null)) return 'started';
  if (rows.some((r) => r.adopted === true)) return 'adopted';
  return rows.length > 0 ? 'saved' : 'not_started';
}
