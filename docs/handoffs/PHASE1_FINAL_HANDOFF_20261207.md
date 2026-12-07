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

## 進捗（2026-12-07 最終セッション）

### STAGE4（/okr）計画書の財務項目編集: 本番では対象画面が未公開（判断が必要）
- 新STAGE4の計画書画面は `NEXT_PUBLIC_STAGE4_DOCUMENT_SCREEN=true` のときだけ有効。既定はOFF。
- `.env.development.local` にだけ設定があり、本番の環境変数は未確認（本番では従来の画面が表示される）。
- 判断事項: 本番でフラグを有効にするか。有効化はビルド時の設定変更で、全利用者に新画面が出るため経営判断が必要。

### STAGE5（/execution）実績登録: 未完了
- 施策の詳細に「対象年月」（type=month）、「配送件数（1台あたり）の実績値」「基準日」が出る。対象年月を入れると実績値欄が有効になる。
- 登録ボタン「実績の登録（財務・KPI・KR）」は、施策を開く操作によって表示されたりされなかったりする。自動操作では安定して押せていない。
- 次の調査: 施策を開く操作（getByText と button の違い）と、登録ボタンの表示条件。
- 注意: 「実績を保存」は AI の点検（/api/companion/risk-review）を呼ぶ別のボタン。登録ではない。

### 未実施（残り）
- STAGE5 実績登録（上記）
- STAGE6 借入条件編集・保存（折りたたみ内の借入欄）
- AI経営コンサルタントの承認付き保存
- 担当者のKPI実績登録（OKR行あり・なし）
- 最終判定・報告書更新・同期

### 検証データの状態
- STAGE3・STAGE6の検証変更は元に戻している（STAGE3は stage3_strategy_books の version 28）。
- STAGE5の試行では保存は発生していない（strategy_data の revision 125 のまま）。

## 最終セッションの確認結果（STAGE4・STAGE5）

### STAGE4 計画書の財務項目
- 本番の計画書APIは有効（空の入力で生成APIが 503 ではなく 400 を返すことで確認。無効時は 503）。機能フラグ（STAGE4_PLAN_API_ENABLED）は変更していない。
- 新STAGE4の画面（NEXT_PUBLIC_STAGE4_DOCUMENT_SCREEN）は本番で無効のまま。財務項目の金額編集の画面は、この新画面にしか確認できなかった。
- 既存画面の「AIで実行計画書を作成」（継続配送案件）は 422 で失敗し、GENERATION_FAILED の計画書が1件作られた（検証の副作用。削除せず記録のみ）。
- 既存の DRAFT 計画書（pv-route-1）には財務項目（financeItems 1件）と利用者の金額編集（user_edits.finance:F1:amountYen）が保存されている。
- 判断事項: 財務項目の金額編集を画面で検証するには、新STAGE4画面の有効化（本番フラグ変更）が必要。APIだけの検証は画面検証の代わりにならない。

### STAGE5 実績登録（未完了）
- 施策詳細の表示は、開き方（ボタン／見出し）で内容が変わる。対象年月（type=month）は native setter で入力可能。
- 「実績の登録（財務・KPI・KR）」ボタンは、見出し経由で開いた詳細にのみ出る。その状態で自動操作が安定しなかった。
- 「実績を保存」ボタンは AI の点検 API（/api/companion/risk-review）を呼ぶ別物。

### 未実施
- STAGE5 実績登録、STAGE6 借入条件、AI承認付き保存、担当者のKPI実績登録（OKR行あり・なし）、最終判定。

## 最終指示への対応（STAGE4・422・STAGE5/6・AI・KPI）

### 2. 既存STAGE4「AIで実行計画書を作成」の422・GENERATION_FAILED
- 原因: AIの出力が計画エンジンの検証（`runExecutionPlanEngine`）で不合格になった（`cause: VALIDATION`、lib/stage4/plan/planGenerate.ts）。失敗時は GENERATION_FAILED に更新され、422 を返す。出力は毎回変わるため、再実行で結果が変わる。
- 再実行: 同じ施策を再生成すると 201 CREATED。失敗した記録は再利用されて DRAFT になり、重複は作られない（継続配送案件: 計画書1件、DRAFT）。
- 判断: 検証の不合格を記録して失敗として返す設計どおり。製品の不具合とは判定しない。ただし 422 の詳細（messages）は画面で利用者に十分に伝わっているかは未確認。

### 1. STAGE4 新しい計画書画面（本番は無効のまま）
- 開発環境（.env.development.local の機能フラグ=true）で画面を確認できた。本番の機能フラグは変更していない。
- 計画書（DRAFT: pv-route-1）の「計算方式」は select（DIRECT_AMOUNT など）。「売上増加（参考試算の売上）の売上の金額」に入力し「計画を保存」。
- 結果: 計画書の user_edits（finance:F1:amountYen）は変化せず（1000000のまま）。戦略データにも値は反映されず、保存は戦略データのRPC（save_strategy_data_snapshot）として送られた。
- 未確認: 財務効果は「確認」が必要な仕様の可能性がある。確認操作の位置と、確認後に計画書へ保存されるかは未確認。
- 注意: 検証中の操作で戦略データの revision が増えた（125→127）。業務内容の変更はない（金額の書き込みなし）。

### 3. STAGE5 実績登録
- 施策の詳細で、対象年月（type=month）と実績値の欄は確認済み。登録ボタンの位置と表示条件は、コードを読んで特定する必要があり、今回は未完了。

### 4. 未完了
- STAGE5 実績登録、STAGE6 借入条件、AI経営コンサルタントの承認付き保存、担当者のKPI実績登録（OKR行あり・なし）、STAGE4 財務項目の保存の確定。
- 手動確認が必要な候補: STAGE4 の財務効果の確認・保存の手順（経営者または担当者が画面で1回操作して記録）。
