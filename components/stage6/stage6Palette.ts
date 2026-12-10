// STAGE6 専用の配色。共通トークン（lib/ui/tokens）は他のSTAGEと共有するため変更しない。
export const STAGE6_COLORS = {
  /* 決算実績・登録実績・主要グラフ */
  actual: '#0071E3',
  /* プロジェクト計画・補助データ */
  plan: '#A7C7E7',
  /* 既存事業の見通し・計画の棒 */
  baseline: '#D9E2ED',
  /* メインテキスト */
  text: '#1D1D1F',
  /* 補足テキスト・目標線 */
  muted: '#86868B',
  /* ライトグレー背景 */
  surface: '#F5F5F7',
  /* 控えめな境界線・補助線 */
  border: '#E5E5EA',
  /* 警告・マイナス値（既存の意味を維持） */
  negative: '#d70015',
} as const;
