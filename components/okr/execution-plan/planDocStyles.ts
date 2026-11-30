/* 実行計画書（文書型）の表示用スタイル。すべて .plan-page 以下に限定する。 */
/* 財務効果の折りたたみ見出し：開閉の向きを示す（▶／▼）。閉じていても状態が分かるように薄い背景と枠線を付ける */
export const PLAN_FINANCE_FOLD_CSS = `
.plan-finance { margin-top: 12px; }
.plan-finance-summary {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
  padding: 10px 14px 10px 10px; list-style: none; cursor: pointer;
  background: #f2f5f8; border: 1px solid #b8c9d9; border-radius: 8px;
}
.plan-finance-summary::-webkit-details-marker { display: none; }
.plan-finance-summary::before {
  content: '▶'; display: inline-block; width: 1.2em; color: #3e6185; font-size: 12px;
}
.plan-finance[open] > .plan-finance-summary::before { content: '▼'; }
.plan-finance-title { font-weight: 700; color: #1f2a44; }
.plan-finance-status { font-size: 13px; color: #4b5563; }
.plan-finance-body { margin-top: 10px; }
`;

export const PLAN_DOC_CSS = "/* 実行計画書の画面試作（独立）。日本の業務文書の見た目。横幅に合わせて伸縮し、固定幅にしない。 */\n\n.plan-page {\n  --ink: #1f2a44;\n  --ink-soft: #4b5563;\n  --rule: #c9ced8;\n  --paper: #ffffff;\n  --wash: #f2f5f8;\n  --accent: #3e6185;\n  --hold: #b25e00;\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 0;\n  padding: 12px 0 40px;\n  color: var(--ink);\n  font-family: 'Yu Gothic UI', 'Yu Gothic', 'Hiragino Sans', 'Meiryo', sans-serif;\n  font-size: 15px;\n  line-height: 1.9;\n}\n\n.plan-page * {\n  box-sizing: border-box;\n}\n\n/* 操作バー */\n.plan-toolbar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 12px 16px;\n  padding: 10px 14px;\n  margin-bottom: 14px;\n  background: var(--wash);\n  border: 1px solid var(--rule);\n  border-radius: 10px;\n}\n\n.plan-select {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  font-size: 13px;\n  color: var(--ink-soft);\n  white-space: nowrap;\n}\n\n.plan-select select {\n  min-width: 14rem;\n  max-width: 100%;\n  padding: 6px 10px;\n  font-size: 14px;\n  border: 1px solid var(--rule);\n  border-radius: 6px;\n  background: #fff;\n  color: var(--ink);\n}\n\n.plan-toolbar-actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-left: auto;\n}\n\n.plan-edit-state {\n  font-size: 13px;\n  color: var(--hold);\n}\n\n.plan-edit-note {\n  flex-basis: 100%;\n  font-size: 12px;\n  color: var(--ink-soft);\n}\n\n.plan-btn-primary,\n.plan-btn-quiet {\n  font: inherit;\n  font-size: 14px;\n  padding: 7px 14px;\n  border-radius: 6px;\n  cursor: pointer;\n}\n\n.plan-btn-primary {\n  color: #fff;\n  background: #0071e3;\n  border: 1px solid #0071e3;\n}\n\n.plan-btn-primary:hover {\n  background: #0066cc;\n}\n\n.plan-btn-quiet {\n  color: var(--ink-soft);\n  background: #fff;\n  border: 1px solid var(--rule);\n}\n\n/* 文書（A4縦のイメージ。横幅は画面に合わせて伸縮する） */\n.plan-paper {\n  container-type: inline-size;\n  width: 100%;\n  max-width: 60rem;\n  margin: 0 auto;\n  padding: clamp(20px, 4vw, 52px) clamp(18px, 5vw, 60px);\n  background: var(--paper);\n  border: 1px solid var(--rule);\n  border-radius: 4px;\n  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.05);\n}\n\n.plan-paper-head {\n  padding-bottom: 14px;\n  border-bottom: 2px solid var(--ink);\n}\n\n.plan-kicker {\n  font-size: 12px;\n  letter-spacing: 0.2em;\n  color: var(--ink-soft);\n}\n\n.plan-title {\n  margin: 4px 0 12px;\n  font-size: clamp(20px, 2.6vw, 26px);\n  line-height: 1.5;\n  font-weight: 700;\n}\n\n.plan-basics {\n  width: 100%;\n  border-collapse: collapse;\n  font-size: 14px;\n}\n\n.plan-basics th,\n.plan-basics td {\n  padding: 6px 10px;\n  border: 1px solid var(--rule);\n  text-align: left;\n  vertical-align: top;\n}\n\n.plan-basics th {\n  width: 7.5rem;\n  background: var(--wash);\n  font-weight: 600;\n  color: var(--ink-soft);\n}\n\n.plan-company {\n  margin: 10px 0 0;\n  font-size: 13px;\n  color: var(--ink-soft);\n  text-align: right;\n}\n\n/* 節 */\n.plan-section {\n  margin-top: 26px;\n  border: 0;\n  padding: 0;\n}\n\n.plan-h2 {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  margin: 0 0 10px;\n  padding-bottom: 6px;\n  font-size: 18px;\n  font-weight: 700;\n  border-bottom: 1px solid var(--rule);\n}\n\n.plan-no {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 26px;\n  height: 26px;\n  flex: 0 0 auto;\n  border-radius: 50%;\n  background: var(--ink);\n  color: #fff;\n  font-size: 13px;\n}\n\n.plan-h3 {\n  margin: 14px 0 2px;\n  font-size: 14px;\n  font-weight: 700;\n  color: #334155;\n}\n\n.plan-h4 {\n  margin: 12px 0 4px;\n  font-size: 13px;\n  font-weight: 700;\n  color: var(--ink-soft);\n}\n\n.plan-p {\n  margin: 0 0 6px;\n  white-space: pre-wrap;\n}\n\n.plan-inline {\n  display: inline;\n  margin: 0;\n}\n\n.plan-strong {\n  font-weight: 700;\n}\n\n.plan-note {\n  font-size: 12px;\n  color: var(--ink-soft);\n}\n\n.plan-owner {\n  margin-top: 2px;\n  font-size: 12px;\n  color: var(--ink-soft);\n}\n\n.plan-list {\n  margin: 4px 0 8px;\n  padding-left: 1.4em;\n}\n\n.plan-list li {\n  margin: 2px 0;\n}\n\n.plan-ordered {\n  list-style: decimal;\n}\n\n/* 表 */\n.plan-table {\n  width: 100%;\n  border-collapse: collapse;\n  margin: 6px 0 4px;\n  font-size: 14px;\n}\n\n.plan-table th,\n.plan-table td {\n  padding: 8px 10px;\n  border: 1px solid var(--rule);\n  text-align: left;\n  vertical-align: top;\n  line-height: 1.6;\n}\n\n.plan-table th {\n  background: var(--wash);\n  font-weight: 600;\n  color: var(--ink-soft);\n  white-space: nowrap;\n}\n\n.plan-col-no {\n  width: 3.2rem;\n  text-align: center !important;\n}\n\n.plan-col-title {\n  width: 32%;\n}\n\n.plan-col-due {\n  width: 8.5rem;\n  white-space: nowrap;\n}\n\n.plan-kpi-confirmed td {\n  background: #fbfcfe;\n}\n\n.plan-tag {\n  display: inline-block;\n  margin-left: 6px;\n  padding: 0 6px;\n  font-size: 11px;\n  line-height: 1.6;\n  border-radius: 4px;\n  border: 1px solid var(--rule);\n  color: var(--ink-soft);\n  white-space: nowrap;\n  vertical-align: 1px;\n}\n\n.plan-tag-hold {\n  border-color: #b25e00;\n  color: var(--hold);\n  background: #fff4e0;\n}\n\n.plan-fin {\n  display: inline-block;\n  padding: 0 6px;\n  font-size: 12px;\n  border-radius: 4px;\n  white-space: nowrap;\n}\n\n.plan-fin-none {\n  color: var(--ink-soft);\n  background: var(--wash);\n  border: 1px solid var(--rule);\n}\n\n.plan-fin-some {\n  color: var(--accent);\n  background: #eaf3ff;\n  border: 1px solid #b8c9d9;\n}\n\n/* 編集（修正モードのときだけ、境界を控えめに示す） */\n.plan-edit-target {\n  display: block;\n  width: 100%;\n  margin: 0;\n  padding: 2px 4px;\n  font: inherit;\n  text-align: left;\n  color: inherit;\n  background: transparent;\n  border: 1px dashed transparent;\n  border-radius: 4px;\n  cursor: pointer;\n}\n\n.plan-edit-target.plan-edit-inline {\n  display: inline;\n  width: auto;\n  padding: 0 4px;\n}\n\n.plan-edit-target:hover,\n.plan-edit-target:focus-visible {\n  border-color: #b8c9d9;\n  background: #f2f5f8;\n  outline: none;\n}\n\n.plan-edit-open {\n  display: grid;\n  gap: 6px;\n  margin: 2px 0 6px;\n}\n\n.plan-edit-open textarea,\n.plan-edit-open input,\n.plan-edit-open-inline input {\n  width: 100%;\n  padding: 6px 8px;\n  font: inherit;\n  border: 1px solid #b8c9d9;\n  border-radius: 4px;\n  background: #fff;\n}\n\n.plan-edit-open-inline {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.plan-edit-open-inline input {\n  width: auto;\n}\n\n.plan-edit-open .plan-btn-quiet,\n.plan-edit-open-inline .plan-btn-quiet {\n  justify-self: start;\n  padding: 3px 10px;\n  font-size: 12px;\n}\n\n/* 補足・フッター */\n.plan-supplement {\n  margin-top: 30px;\n  border-top: 1px solid var(--rule);\n  padding-top: 10px;\n}\n\n.plan-supplement summary {\n  cursor: pointer;\n  font-size: 13px;\n  color: var(--ink-soft);\n}\n\n.plan-supplement-body {\n  padding: 4px 0 6px;\n  font-size: 13px;\n}\n\n.plan-evidence-label {\n  font-weight: 600;\n  color: var(--ink-soft);\n}\n\n.plan-paper-foot {\n  margin-top: 28px;\n  padding-top: 10px;\n  border-top: 1px solid var(--rule);\n  font-size: 11px;\n  color: var(--ink-soft);\n  text-align: right;\n}\n\n/* 狭い画面（タブレット）：文書の余白と表の文字を詰める。横幅に合わせて読めるようにする */\n@media (max-width: 900px) {\n  .plan-page {\n    font-size: 14px;\n  }\n  .plan-table {\n    font-size: 13px;\n  }\n  .plan-table th,\n  .plan-table td {\n    padding: 6px 7px;\n  }\n  .plan-col-title {\n    width: 34%;\n  }\n  .plan-col-due {\n    width: 6.8rem;\n  }\n}\n\n@container (max-width: 520px) {\n  .plan-basics th,\n  .plan-basics td {\n    padding: 6px;\n  }\n  .plan-basics th {\n    width: 4.6rem;\n  }\n}\n\n.plan-next {\n  margin: 24px auto 0;\n  max-width: 60rem;\n  padding: 16px 18px;\n  background: #ffffff;\n  border: 1px solid var(--rule);\n  border-radius: 4px;\n}\n\n.plan-next .plan-h3 {\n  margin-top: 0;\n}\n\n.plan-next-actions {\n  margin-top: 12px;\n}\n\n.plan-btn-primary:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.plan-action-fields {\n  display: grid;\n  grid-template-columns: max-content 1fr;\n  gap: 2px 8px;\n  margin: 6px 0 0;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n.plan-action-fields dt {\n  color: var(--ink-soft);\n  font-weight: 600;\n}\n\n.plan-action-fields dd {\n  margin: 0;\n}\n\n\n.plan-main {\n  margin: 0 0 18px;\n}\n\n.plan-status {\n  margin: 0 0 12px;\n  padding: 10px 14px;\n  background: #eaf3ff;\n  border: 1px solid #b8c9d9;\n  border-radius: 8px;\n}\n\n.plan-status-title {\n  margin: 0;\n  font-weight: 700;\n}\n\n.plan-status-next {\n  margin: 4px 0 0;\n  font-size: 13px;\n}\n\n.plan-guide {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));\n  gap: 8px;\n  margin: 0 0 14px;\n  font-size: 12px;\n}\n\n.plan-guide-item {\n  padding: 8px 10px;\n  background: #fff;\n  border: 1px solid var(--rule);\n  border-radius: 6px;\n}\n\n.plan-guide dt {\n  font-weight: 700;\n  color: var(--ink);\n}\n\n.plan-guide dd {\n  margin: 2px 0 0;\n  color: var(--ink-soft);\n}\n\n.plan-regen {\n  margin: 0 0 14px;\n}\n\n.plan-regen-panel {\n  margin: 0 0 14px;\n  padding: 12px 14px;\n  background: #fff;\n  border: 1px solid #b8c9d9;\n  border-radius: 8px;\n}\n\n.plan-ref {\n  margin-top: 26px;\n  padding-top: 10px;\n  border-top: 1px solid var(--rule);\n}\n\n.plan-ref-summary {\n  cursor: pointer;\n  padding: 6px 0;\n  font-weight: 600;\n  color: var(--ink-soft);\n}";

/* 実施事項のブロック・まとめて編集・KPIの編集行（画面の書式。Apple風：余白と細い区切り線で区別する） */
export const PLAN_ACTION_CSS = `
.plan-page .plan-action-list { display: grid; }
.plan-page .plan-action { padding: 16px 0; border-top: 1px solid #c9ced8; }
.plan-page .plan-action:first-child { border-top: 0; padding-top: 4px; }
.plan-page .plan-action-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.plan-page .plan-action-no {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; flex: 0 0 auto; border-radius: 50%;
  background: #1f2a44; color: #fff; font-size: 13px;
}
.plan-page .plan-action-title { font-size: 16px; font-weight: 700; color: #1f2a44; }
.plan-page .plan-action-due { margin-left: auto; font-size: 13px; color: #3e6185; white-space: nowrap; }
.plan-page .plan-action-fields { margin: 8px 0 0; font-size: 14px; gap: 6px 14px; }
.plan-page .plan-action-fields dd { margin: 0 0 2px; }
.plan-page .plan-edit-target { border-bottom: 1px dotted #5b82a3; }
.plan-page .plan-edit-target:hover, .plan-page .plan-edit-target:focus-visible { border-bottom-style: solid; }
.plan-page .plan-edit-icon { margin-left: 6px; font-size: 12px; color: #5b82a3; }
.plan-page .plan-edit-group-toggle {
  font: inherit; font-size: 13px; color: #0071e3; background: none; border: 0;
  padding: 4px 0; margin-top: 6px; cursor: pointer;
}
.plan-page .plan-edit-group-toggle:hover { text-decoration: underline; }
.plan-page .plan-group-editor {
  display: grid; gap: 12px; margin-top: 10px; padding: 14px;
  background: #f2f5f8; border-radius: 10px;
}
.plan-page .plan-field { display: grid; gap: 4px; min-width: 0; }
.plan-page .plan-field-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 12px; }
.plan-page .plan-field-label { font-size: 12px; color: #4b5563; }
.plan-page .plan-group-editor textarea,
.plan-page .plan-group-editor input {
  width: 100%; font: inherit; padding: 8px 10px; background: #fff;
  border: 1px solid #b8c9d9; border-radius: 6px;
}
.plan-page .plan-group-editor textarea { resize: vertical; }
.plan-page .plan-kpi-editor > td { padding: 10px; background: #f2f5f8; }
.plan-page .plan-kpi-edit-cell,
.plan-page .plan-kpi-edit-head { white-space: nowrap; text-align: center; }
`;

/* 財務効果・投資の入力と試算結果（第5章）。入力欄の高さ・間隔を統一し、狭い右ペインでも崩れないよう段を折り返す */
export const PLAN_FINANCE_INPUT_CSS = `
.plan-fin-section { margin-top: 18px; }
.plan-fin-meta,
.plan-fin-note { margin: 6px 0; font-size: 14px; line-height: 1.7; color: #4b5563; }
.plan-fin-legend { padding: 0; margin-bottom: 6px; font-size: 14px; font-weight: 600; color: #1f2a44; }
.plan-fin-kinds { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 8px 0 12px; padding: 0; border: 0; min-width: 0; }
@media (max-width: 520px) { .plan-fin-kinds { grid-template-columns: minmax(0, 1fr); } }
.plan-fin-choice { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 8px 12px; font-size: 15px; color: #1f2a44; background: #fff; border: 1px solid #b8c9d9; border-radius: 8px; cursor: pointer; }
.plan-fin-choice:has(input:checked) { border-color: #0071e3; background: #f2f5f8; box-shadow: inset 0 0 0 1px #0071e3; }
.plan-fin-choice input { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; accent-color: #0071e3; }
.plan-fin-card { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 12px 14px; align-items: start; margin: 12px 0; padding: 14px 16px; background: #fff; border: 1px solid #dfe6ee; border-radius: 10px; min-width: 0; }
.plan-fin-card > .plan-fin-cardhead,
.plan-fin-card > .plan-fin-status,
.plan-fin-card > .plan-fin-formula,
.plan-fin-card > .plan-fin-note,
.plan-fin-card > .plan-fin-more,
.plan-fin-card > p,
.plan-fin-card > button { grid-column: 1 / -1; }
.plan-fin-cardhead { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; font-size: 16px; color: #1f2a44; }
.plan-fin-status { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
.plan-fin-chip { display: inline-block; padding: 2px 10px; font-size: 13px; font-weight: 600; color: #0071e3; background: #f2f5f8; border-radius: 999px; }
.plan-fin-formula { margin: 0; font-size: 14px; color: #4b5563; }
.plan-fin-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 14px; color: #1f2a44; }
.plan-fin-field > input,
.plan-fin-field > select,
.plan-fin-field > textarea { width: 100%; min-width: 0; height: 40px; padding: 0 10px; font: inherit; font-size: 15px; line-height: 1.4; color: #1f2a44; background: #fff; border: 1px solid #b8c9d9; border-radius: 8px; }
.plan-fin-field > textarea { height: auto; min-height: 72px; padding: 8px 10px; }
.plan-fin-input { display: flex; align-items: center; gap: 8px; min-width: 0; }
.plan-fin-input input { flex: 1 1 auto; width: auto; min-width: 0; height: 40px; padding: 0 10px; font-size: 16px; text-align: right; font-variant-numeric: tabular-nums; color: #1f2a44; background: #fff; border: 1px solid #b8c9d9; border-radius: 8px; }
.plan-fin-unit { flex: 0 0 auto; min-width: 2.5em; font-size: 15px; color: #1f2a44; }
.plan-fin-preview { font-size: 13px; color: #5b82a3; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.plan-fin-field > input:focus,
.plan-fin-field > select:focus,
.plan-fin-field > textarea:focus,
.plan-fin-input input:focus { outline: 2px solid #b8d4f0; border-color: #0071e3; }
.plan-fin-more { font-size: 14px; color: #4b5563; }
.plan-fin-more > summary { cursor: pointer; color: #0071e3; }
.plan-fin-more > div,
.plan-fin-more > p { margin: 6px 0 0; line-height: 1.7; }
.plan-fin-add { display: inline-flex; align-items: center; justify-self: start; min-height: 40px; padding: 0 16px; font: inherit; font-size: 15px; font-weight: 600; color: #fff; background: #0071e3; border: 1px solid #0071e3; border-radius: 8px; cursor: pointer; }
.plan-fin-add:hover:not(:disabled) { background: #0066cc; }
.plan-fin-add:disabled { opacity: 0.45; cursor: not-allowed; }
.plan-fin-link { min-height: 36px; padding: 0 12px; font: inherit; font-size: 14px; color: #0071e3; background: #fff; border: 1px solid #0071e3; border-radius: 8px; cursor: pointer; }
.plan-fin-link:disabled { opacity: 0.45; cursor: not-allowed; }
.plan-fin-group { margin-top: 18px; padding-top: 12px; border-top: 1px solid #e3e9f0; min-width: 0; }
.plan-fin-sub { margin: 0 0 6px; font-size: 16px; font-weight: 700; color: #1f2a44; }
.plan-fin-list { list-style: none; margin: 4px 0; padding: 0; min-width: 0; }
.plan-fin-saved { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid #e3e9f0; font-size: 15px; color: #1f2a44; min-width: 0; }
.plan-fin-saved-name { flex: 1 1 160px; font-weight: 700; overflow-wrap: anywhere; }
.plan-fin-saved-amount { font-weight: 700; font-variant-numeric: tabular-nums; }
.plan-fin-saved-timing { flex: 1 1 180px; font-size: 14px; color: #4b5563; }
.plan-fin-saved-actions { margin-left: auto; white-space: nowrap; }
.plan-fin-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: 10px; margin: 10px 0; min-width: 0; }
.plan-fin-metric { min-width: 0; padding: 12px 14px; background: #f2f5f8; border-radius: 8px; }
.plan-fin-metric dt { font-size: 13px; color: #5b82a3; }
.plan-fin-metric dd { margin: 4px 0 0; font-size: 18px; font-weight: 700; color: #0071e3; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.plan-fin-metric-wide { grid-column: 1 / -1; }
.plan-fin-op { list-style: none; margin: 0; padding: 0; font-size: 15px; font-weight: 400; color: #1f2a44; }
.plan-fin-addrow { display: grid; gap: 8px; margin: 12px 0; }
.plan-finance-basis { margin-top: 12px; font-size: 14px; }
.plan-finance-basis-summary { cursor: pointer; color: #0071e3; }
`;

/* 保存操作バー：長い計画書を編集中も、スクロールしたまま保存ボタンと保存状態を見られるように下端に固定する（列の中だけで固定し、右のAIパネルには重ならない） */
export const PLAN_SAVEBAR_CSS = `
.plan-savebar { position: sticky; bottom: 0; z-index: 20; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 12px 0 14px; padding: 10px 14px; background: #fff; border: 1px solid #c9ced8; border-radius: 10px; box-shadow: 0 -4px 14px rgba(31, 42, 68, 0.08); }
.plan-savebar-main { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: center; gap: 8px 14px; min-width: 0; }
.plan-savebar-status { font-size: 14px; line-height: 1.5; color: #1f2a44; }
.plan-savebar-busy { color: #0071e3; }
.plan-savebar-warn { color: #8a4b00; }
.plan-savebar-error { color: #b42318; }
.plan-savebar-ok { color: #4b5563; }
.plan-savebar-list { flex-basis: 100%; margin: 0; padding-left: 1.2em; font-size: 13px; line-height: 1.6; color: #8a4b00; }
`;
