# PHASE1 最終業務検証 引き継ぎ（2026-12-07）

## 状態
- 本番: 通常アクセス HTTP 200。Vercel保護は Standard。Data API は ON。
- 検証用企業: PHASE52B2検証用（company_id f8563201-a0e0-4579-9965-2fb55819cdf2）のみに書込み。検証後は元の値に戻す。
- PHASE1 最終判定: 未合格（保留）。

## 今回の修正（本番反映済み）
1. 既存の文章の空欄保存（PR #43）: 利用者が空にした文章項目（mission/vision/value/thought/ceoIntent）だけを空値として送る。ストアの `explicitlyClearedKeys` で管理し、保存成功後に送信分を消す。本番で確認済み（空欄保存・再読込とも空）。
2. 同一項目の競合表示（PR #43、PR #44）: 「他のユーザーが同じ項目を更新しました。最新の内容を確認してから、もう一度保存してください。」を表示し、対象の項目名を補足。入力は保持。表示判定の不具合（完全一致→前方一致）を PR #44 で修正。本番で確認済み。

## 未解決
3. STAGE6 の入力欄が値を受け付けない原因: 未特定。
   - 対象: 「既存事業の見通し（ベースシナリオ）」の増減入力（aria-label「2026年度の売上の増減（百万円）」）。
   - 観測: 初回は幅0・位置(0,0)で描画され、スクロール後は112px・表示される。クリック・フォーカスはできない時がある。
   - 次の調査案: 祖先の content-visibility、表の再描画、FinancePlanSection の state、キーボード操作の可否。
   - 注意: StrategyGuard・コード上の inert/disabled は確認済み（該当なし）。
4. 未実施の画面検証: STAGE3（/cascade）、STAGE4（/okr、計画書の財務項目編集）、STAGE5（/execution、実績登録）、AI経営コンサルタントの承認付き保存、担当者のKPI実績登録（OKR行あり: pv-hub-2 / なし: 別の担当施策が必要）。
   - STAGE2 の編集は admin のみ（仕様）。STAGE2 の全体保存・失敗時の入力保持・再読込・旧タブ競合は合格済み。

## 検証の進め方（再利用する方法）
- 認証: accounts.json（%USERPROFILE%\.growth-verify）から role ごとのメール・パスワード。admin は TOTP（totpSecret）で MFA。
- 画面操作: Playwright（リポジトリの node_modules）。Node の ESM スクリプトを %TEMP% に置き、終了後に削除する。
- 画面の入力欄は `input[aria-label=...]` や `textarea[placeholder^=...]` で指定。STAGE2 は「入力」タブの既定表示。
- DB 確認: REST（ユーザーJWT）で strategy_data を読む。書込みは save_strategy_data_snapshot（p_row に変えた列だけ）。
- 競合の確認: 2つの BrowserContext で同じページを開き、片方を保存後にもう片方を保存する。

## 変更の記録
- 検証で変更した値（STAGE2 の vision/mission）は元に戻した（revision は 76 から 118 まで進んだ）。
- 業務データ（departments・mission）は検証前のベースラインと一致（確認済み）。
- 保存のたびに user_id と updated_by が直近の保存者に変わる（既存RPCの仕様）。

## 次の作業
1. STAGE6 の入力欄の原因を特定し、不具合なら修正して本番反映・再検証。
2. STAGE3・STAGE4・STAGE5 の画面で保存（全体保存・部分保存・財務項目・実績登録）を確認し、DB と再読込で一致を確認。
3. AI経営コンサルタントの承認付き保存を確認。
4. 担当者のKPI実績登録を、OKR行あり（pv-hub-2）と OKR行なし（別の担当施策を用意）の両方で確認。
5. 報告書の更新（docs/reports/POC_REMEDIATION_PHASE1_IMPLEMENTATION_20261207.md）、DB_CHANGE_HISTORY.md の追記、ローカル・GitHub・Vercel・Supabase の同期。

## 進捗（2026-12-07 後半）

### ③ STAGE6 入力欄の原因（切り分け済み・製品の不具合ではない）
- 原因: 対象の入力欄（「既存事業の見通し（ベースシナリオ）」の増減）は、折りたたみ `<details>`（summary「財務計画の詳細・設定」）の中にある。閉じた状態では内容は描画されるが操作できない。
- 確認: 折りたたみを開くと、入力・保持とも正常。ビューポートの変更（1280〜1920）でも結果は同じ。
- 対応: 製品コードの修正は不要。検証は折りたたみを開いてから行う。

### STAGE6 財務入力の保存（合格）
- 「財務計画を保存」で保存RPC 200。値は `csv_finance_data` に保存。
- 再読込で値が一致。元の値へ復元済み。

### STAGE3 戦略書の保存（合格）
- 保存先は `stage3_strategy_books`（strategy_data ではない）。
- 手順: 「戦略書を編集」→ 項目の ✎ をクリック → 編集欄を変更 → 「編集を保存」→ 「全体保存」。
- 結果: 書籍の version 25→26→27 で反映。再読込で一致。元に戻して version 28。
- 注意: 「編集を保存」だけで保存されるかは未確認。全体保存も併用した。

### 未実施（残り）
- STAGE4 計画・財務項目編集（/okr、stage4_plan_documents）
- STAGE5 実績登録（/execution）
- STAGE6 借入条件編集・保存（折りたたみ内の借入欄）
- AI経営コンサルタントの承認付き保存
- 担当者のKPI実績登録（OKR行あり・なし）
- 最終判定・報告書・同期
