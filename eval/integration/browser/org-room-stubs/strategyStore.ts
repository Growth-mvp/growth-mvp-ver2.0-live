/* 組織変革ルームの実ブラウザ検証用（評価専用）：戦略IDは架空の値。 */
export function useStrategyStore(selector?: (state: unknown) => unknown) {
  const state = { strategyId: '00000000-0000-4000-8000-0000000057a1' };
  return selector ? selector(state) : state;
}
