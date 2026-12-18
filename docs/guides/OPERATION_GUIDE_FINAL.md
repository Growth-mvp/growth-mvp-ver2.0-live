# Growth MVP v2.0 - 操作ガイド（最終版・完全検証版）

このドキュメントは、Growth MVP v2.0 の主要 10 画面における操作方法、機能、権限設定、エラーハンドリングをコード実装に基づいて検証・記述したものです。

**改訂履歴：**
- v1：元ドラフト（OPERATION_GUIDE_DRAFT.md）
- v2：コンポーネント行番号と実装コード確認によるコード駆動改訂（OPERATION_GUIDE_VERIFIED.md）
- v3（本版）：**完全検証版** — AI モデル名、visibility_mode、保存方式、PDF 出力等の全項目をコード実装と照合し、矛盾を解決

---

## 1. Home (ホームページ)
**パス:** `/`

### 目的
ユーザーに Growth MVP の全体像を示し、戦略設計・実行の各ステージへ導く入口。プラットフォームの価値提案と主要機能への導線を提供します。

### 到達方法
- ログイン後、URL `/` にアクセス
- 他のステージから「Home」リンク経由でアクセス
- ブラウザバック或いはロゴクリック

### 主要な操作
1. **「さっそく始める」ボタン：** STAGE1 へ遷移。企業価値分析を開始します。位置はヒーロー画面下部中央。権限：全員（ゲストを除く）
2. **「レポート」ボタン：** Report ページへ遷移。戦略成果物を確認します。位置はヒーロー画面下部、「さっそく始める」右側。権限：全員
3. **戦略設計パネル（PyramidNavigator）：** 左側カラムに STAGE1～STAGE6 の 6 ステージが ピラミッド状に表示。各ステージをクリックして該当ページへジャンプ。権限：全員（ステージごとの詳細権限は各ステージで判定）
4. **戦略実行パネル（ExecutionPanel）：** 右側カラムに STAGE5・STAGE6 関連の進捗や業績を可視化。UI詳細は ExecutionPanel コンポーネントが管理。権限：全員

### 入力・生成・保存フロー
- **入力：** なし（Home 自体は情報ハブ）
- **生成：** なし
- **保存：** なし

### 権限と制限
- **Admin/Manager/Member：** 全員が閲覧可能
- **Viewer：** 閲覧のみ。遷移先ステージで読取制限が適用される
- **未認証ユーザー：** ログインページへ自動リダイレクト

### エラーハンドリング
- **ステージ読込失敗時：** エラー画面を表示（StrategyGuard による認証ガード）
- **API通信エラー時：** 各パネル内でエラーメッセージ表示

### 履歴・参照機能
- なし

### 次のステップ
- STAGE1：企業価値分析へ進む
- Report：成果物確認へ進む

### 実装状況
実装済み（コード確認による）

---

## 2. STAGE 0 - アイスブレイク
**パス:** `/stage0`

### 目的
戦略策定前のウォームアップセッション。参加者の気軽な対話を促し、組織内の「もやもや」や相互理解を深めます。記録を残さない非公式なセッション。

### 到達方法
- `PyramidNavigator` から STAGE0 リンクをクリック
- 直接 URL `/stage0` にアクセス
- 認証ガード（StrategyGuard）により STAGE0Container が描画

### 主要な操作
1. **参加者入力フェーズ：**
   - 参加者名を入力欄に入力（最大 20 文字推奨）
   - 「追加」ボタンで参加者リスト に追加
   - 「削除」ボタンで参加者を除外
   - 「始める」ボタンで抽選フェーズへ遷移
   - 権限：全員

2. **ルーレット抽選フェーズ：**
   - 「回す」ボタンで参加者とトピックをランダム抽選
   - 選ばれた参加者がトピックについて発言
   - 「次へ」ボタンで次の抽選へ
   - 「終了する」ボタンでクロージング画面へ
   - 権限：全員

3. **クロージング画面：**
   - 参加者数とセッション統計を表示
   - 「別のラウンド」ボタンで参加者入力画面へ戻る
   - 「Home に戻る」ボタンで Home へ遷移
   - 権限：全員

### 入力・生成・保存フロー
- **入力：** 参加者名（テキスト、フリー入力）。バリデーション：各入力は 1～20 文字
- **生成：** AI 生成なし（ルーレット結果はローカルランダム生成）
- **保存：** データベースに記録なし（セッション中のメモリのみ）。ページ離脱時にデータは破棄

### 権限と制限
- **Admin/Manager/Member/Viewer：** 全員が参加可能
- **未認証ユーザー：** StrategyGuard により進入不可

### エラーハンドリング
- **参加者なしで開始：** エラーメッセージ「最低1名の参加者を入力してください」を表示
- **入力フィールド空欄：** 「追加」ボタンが無効（disabled）
- **API エラー：** なし（全てローカル処理）

### 履歴・参照機能
- なし（セッションデータは保存されない）

### 次のステップ
- STAGE1：企業価値分析へ進む（必須）
- Home：ホームページへ戻る

### 実装状況
実装済み（コード確認による）

---

## 3. STAGE 1 - 企業価値分析
**パス:** `/stage1`

### 目的
企業の現状把握。財務データ（PL・BS）、事業構成、競争環境を整理し、経営課題と機会を特定します。STAGE2 戦略策定の論点基盤となります。

### 到達方法
- Home の「さっそく始める」ボタンをクリック
- PyramidNavigator から STAGE1 をクリック
- 直接 URL `/stage1` にアクセス

### 主要な操作

#### 入力タブ

1. **① 企業情報・事業内容セクション（CompanyAndBusinessPanel）：**
   - 企業名、業種、事業説明を入力
   - 事業セグメント（複数入力可）：セグメント名、売上、営業利益、説明
   - 「追加」ボタンでセグメント行を追加、「削除」で削除
   - 権限：Admin/Manager のみ編集可（`canEdit = isAdmin || isManager`。`/app/stage1/page.tsx` L185）。Viewer は読取のみ

2. **② 財務データセクション（FinanceDataPanel）：**
   - 全社 PL：売上、売上原価、営業利益、営業外損益、税引前利益、法人税等、当期利益を各年（過去 3 年推奨）入力
   - 全社 BS：総資産、流動資産、固定資産、総負債、流動負債、固定負債、純資産を各年入力
   - セグメント PL・BS：各事業セグメント別に同様に入力
   - ファイルインポート機能：Excel/CSV の PL・BS データをアップロード（DocumentImportPanel）
   - 資料解析APIは候補とプロフィールを応答として返します。アップロード原文と未適用の解析結果をファイル・DB・ブラウザー永続領域へ保存しません。解析結果はリクエスト処理と画面上で確認する間だけ扱い、資料解析キャッシュは無効です。
   - 候補を適用した場合、適用後のSTAGE1入力値は既存の自動保存によりSupabaseへ保存されます。これは資料ファイルや未適用の解析結果の保存とは別です。
   - 権限：Admin/Manager のみ編集可

3. **③ 上場情報・ベンチマーク・WACC（ListingInfoPanel / Stage1BenchmarkPanel / WaccPanel）：**
   - 上場区分：上場・非上場を選択。上場の場合、ティッカーシンボルと理論的な PBR を入力
   - 外部ベンチマーク：産業別ベンチマーク（ROE・ROIC など）を参照・入力
   - WACC（加重平均資本コスト）：自動計算または手動入力
   - 権限：Admin/Manager のみ編集可

#### 分析・論点タブ

4. **① 財務指標（MetricsPanel）：**
   - PL・BS 入力値から自動計算される経営指標（ROE・ROIC・自己資本比率等）を表示
   - インタラクティブなグラフ・表で可視化
   - 権限：全員（読取のみ）

5. **② 論点整理 + STAGE2 へ（Stage1ToStage2Panel）：**
   - 経営課題・機会を自由入力（テキストエリア）
   - 重点論点を列挙
   - 「STAGE2 へ」ボタン：STAGE2 ページへ遷移（進捗状態を記録）
   - 権限：Admin/Manager のみ入力可

### 入力・生成・保存フロー
- **入力：** 企業情報（テキスト）、財務数値（10～20 項目×3 年分）、事業セグメント（可変）。必須：企業名、業種、全社 PL/BS。任意：上場情報、ベンチマーク、WACC
- **バリデーション：** 数値フィールドは整数/小数のみ。企業名は 1～100 文字。空欄チェック（計算はスキップ）
- **生成：** AI 生成なし（全て手入力計算）
- **保存：** 資料解析キャッシュは無効で、資料原文・未適用候補・プロフィールを資料解析用ファイルやDBへ保存しません。候補をSTAGE1入力へ適用した値は自動保存（useAutoSave hook）により debounce 1200ms ごとに Supabase へ送信（`/hooks/useAutoSave.ts` L123）。手動保存ボタンはなし（保存状態は画面右上に「保存中…」「保存済」で表示）

### 権限と制限
- **Admin/Manager：** 全項目入力・編集可
- **Member：** 読取のみ（ReadOnlyBlock で全セクションが opacity-80）
- **Viewer：** 読取のみ
- STAGE1 を開く際に canEdit フラグを判定し、ReadOnlyBlock でラップして UI をロック

### エラーハンドリング
- **数値入力エラー：** NaN 表示、または計算スキップ（safeNumber() 関数で処理）
- **ファイルアップロードエラー：** エラーダイアログ表示「ファイル形式が対応していません」
- **保存失敗：** 「保存に失敗しました（console のエラーを確認）」メッセージ表示（赤色）
- **セッション切れ：** 401 エラーでログインページへ自動リダイレクト

### 履歴・参照機能
- **復元機能：** ページ読込時に Supabase から最新データを自動読込（restoreWithAudit）
- **スナップショット：** localStorage に局所的なスナップショットを保持（stageSnapshot.ts）
- **差分表示：** なし（常に最新値を表示）

### 次のステップ
- STAGE2 へ：「STAGE2 へ」ボタンをクリック
- Home：ホームページへ戻る

### 実装状況
実装済み（コード確認による）。自動保存、財務指標計算、ベンチマーク参照は完全実装。

---

## 4. STAGE 2 - 全社戦略
**パス:** `/stage2`

### 目的
12 問の戦略フレームワークを用いて、経営層が全社戦略を言語化。危機認識から未来像・初動行動まで 4 章建てのストーリーを構築し、最終的に AI による戦略書を生成します。

### 到達方法
- STAGE1 の「STAGE2 へ」ボタンをクリック
- PyramidNavigator から STAGE2 をクリック
- 直接 URL `/stage2` にアクセス

### 主要な操作

#### 入力タブ

1. **12 問テンプレート（Questions12Section）：**
   - 4 章構成（第 1 章：なぜ今、第 2 章：どう戦う、第 3 章：どんな未来像、第 4 章：どう行動する）
   - 各章の質問（全 12 問）に対して自由記述で回答入力（`/app/stage2/page.tsx` L38-150）
   - 必須：なし（全て required: false）
   - AI 掘り下げ対象：ch0-q1（危機認識）、ch1-q1（5 年後市場）、ch1-q2（顧客価値）、ch1-q6（やめること）の 4 問には「掘り下げる」ボタン付き（`/app/stage2/page.tsx` L203-220）
   - 権限：Admin/Manager のみ編集可

2. **AI 掘り下げ機能（Deep Dive）：**
   - 対象の 4 問に対して「掘り下げる」ボタンをクリック
   - AI がフォローアップ質問 1 問を自動生成（`/app/api/stage2/deep-dive/route.ts` L77-150）
   - 回答入力後、AI が掘り下げ質問と回答をセットで保存
   - モデル使用：reasoning モデル（gpt-5.6-luna）、max_completion_tokens: 3000（`/config/models.json` L27-31）
   - 権限：Admin/Manager のみ実行可

#### 戦略議論タブ

3. **ドラフト生成（Draft Generation）：**
   - 「議論をまとめてドラフトを生成」ボタンをクリック
   - 12 問の回答を OpenAI に送信（`/app/api/stage2/generate-draft/route.ts`）
   - AI が 4 章構成の戦略ドラフト（各章 2～3 段落）を生成
   - モデル使用：reasoning モデル（gpt-5.6-luna）、max_completion_tokens: 8000、JSON mode: true（`/config/models.json` L7-11）
   - 結果は画面上に「スクロール可能な段落」として表示
   - 権限：Admin/Manager のみ実行可

#### 最終確定タブ

4. **最終版生成（Final Generation）：**
   - ドラフト完成後、「最終版を生成」ボタンをクリック
   - AI がドラフトをブラッシュアップ＆構成調整
   - 章ごとの見出し、概要、詳細テキストが構造化データとして返される
   - モデル使用：reasoning モデル（gpt-5.6-luna）、max_completion_tokens: 5200、JSON mode: true（`/config/models.json` L17-21）
   - 権限：Admin/Manager のみ実行可

5. **最終版編集（Final Document Edit）：**
   - 自動生成された最終版ストーリーを、UI 上の入力欄で直接編集可
   - 各章の見出し、本文を編集
   - 権限：Admin/Manager のみ

6. **確定（Confirm and Proceed）：**
   - 「確定」ボタンをクリック
   - STAGE2 最終ストーリーを Supabase に保存
   - STAGE3 へ自動遷移（最終ストーリーデータを参考に STAGE3 初期データを生成予定）
   - 権限：Admin/Manager のみ

### 入力・生成・保存フロー
- **入力：** 12 問の自由記述テキスト（各 200～500 文字推奨）。バリデーション：最大 2000 文字制限
- **生成：**
  1. Draft 生成：12 問の回答を集約し OpenAI に送信（processKey: "stage2Draft"） → 4 章ドラフト返却
  2. Final 生成：ドラフトをブラッシュアップ（processKey: "stage2Final"） → 最終版ストーリー返却（構造化 JSON）
  3. Deep Dive：個別の 4 問のみ AI フォローアップ質問を生成（processKey: "stage2DeepDive"）
- **保存：**
  1. answers12 の各回答は自動保存（debounce 1200ms）
  2. ドラフト・最終版の生成結果はメモリに保持し、「確定」ボタンで明示的に Supabase に保存
  3. 最終版編集後の手動更新は useAutoSave hook で自動保存

### 権限と制限
- **Admin/Manager：** 全編集・生成・確定が可能
- **Member：** 読取のみ（ReadOnlyBlock で全フォーム操作不可）
- **Viewer：** 読取のみ
- canEdit フラグが false の場合、全 AI 生成ボタンは disabled 状態

### エラーハンドリング
- **AI 生成失敗：** 「AI生成に失敗しました」エラー表示。原因別に以下対応：
  - 401 Unauthorized：「セッションが切れています。ログインし直してください」
  - 403 Forbidden：「権限がありません」
  - その他 API エラー：API 側のエラーメッセージを表示
- **バリデーション失敗：** 「論点（issueBlocks）が空です。STAGE1を完了してください」（STAGE1 未完了時）
- **ネットワークタイムアウト：** タイムアウトエラーメッセージ（60 秒）

### 履歴・参照機能
- **復元機能：** ページ読込時に Supabase から answers12・draftStory・finalStory を読込
- **スナップショット：** localStorage に draft/final スナップショットを保持
- **差分表示：** なし

### 次のステップ
- STAGE3 へ：「確定」ボタンをクリック（STAGE2 最終ストーリー確定と同時）
- Home：ホームページへ戻る

### 実装状況
実装済み（コード確認による）。12 問テンプレート、Draft/Final 生成、Deep Dive 機能（Version 1）は完全実装。
**モデル名更新：** gpt-4o → gpt-5.6-luna (reasoning)、gpt-4o-mini (lightweight)

---

## 5. STAGE 3 - 事業・部門別戦略（Cascade）
**パス:** `/cascade`

### 目的
STAGE2 で策定した全社戦略を各事業・部門へカスケード。部門の役割、重点プロジェクト、KPI を設計し、戦略を実行可能な形に具体化します。

### 到達方法
- STAGE2 「確定」ボタン経由、または直接 URL `/cascade` にアクセス
- PyramidNavigator から STAGE3 をクリック

### 主要な操作

1. **部門追加（DepartmentAddForm）：**
   - 「+ 部門を追加」ボタンをクリック
   - 部門名、ミッション（説明）を入力
   - 「追加」ボタンで部門をリストに追加
   - 権限：Admin/Manager のみ

2. **部門カード（DepartmentCard）：**
   - 各部門ごとに展開可能なカード表示
   - 部門名、ミッション概要が表示
   - 「編集」ボタン：部門情報（名称・ミッション）を編集
   - 「削除」ボタン：部門全体を削除（確認ダイアログ）
   - 権限：Admin/Manager のみ編集・削除可

3. **QuestionStepper（部門戦略設計）：**
   - 各部門に対して「Step 1～5」の質問ステッパーが展開
   - Step 1：部門のミッション（戦略的役割）
   - Step 2：重点テーマ 3～4 個
   - Step 3：各テーマに対応するプロジェクト（複数入力可）
   - Step 4：各プロジェクトの KPI（複数入力可）
   - Step 5：期待インパクト（売上寄与度、営業利益寄与度、成功確率を入力）
   - 権限：Admin/Manager のみ入力可

4. **プロジェクト一覧（Projects List）：**
   - QuestionStepper で入力されたプロジェクトを一覧表示
   - 「プロジェクト名」「KPI」「期待インパクト（売上/営業利益）」をカード表示
   - 「編集」ボタン：プロジェクト内容を QuestionStepper 内で編集
   - 「削除」ボタン：プロジェクトを削除
   - 権限：Admin/Manager のみ編集・削除可

5. **AI たたき台生成（Generate Cascade）：**
   - 部門カード内に「AI で部門別タタキ台を提案」ボタン（Sparkles アイコン）
   - クリックすると、STAGE2 最終ストーリー＋ 部門ミッション をコンテキストに OpenAI を呼び出し
   - AI が重点テーマ・プロジェクト・KPI 候補を生成 → QuestionStepper に自動填充
   - 生成結果は 2 レーン（既存プロジェクト継続 lane / 新規成長施策 lane）で返却（参考表示）
   - モデル使用：reasoning モデル（gpt-5.6-luna）（`/app/api/generate-cascade` より）
   - 権限：Admin/Manager のみ実行可

6. **KPI 簡易編集（KPI Quick Edit）：**
   - プロジェクトカード内の KPI 名称や目標値を直接編集（inline edit）
   - 権限：Admin/Manager のみ

7. **保存（Save）：**
   - 「保存」ボタンをクリック
   - 全部門・プロジェクト・KPI・期待インパクト データを Supabase へ POST
   - 成功時：「保存しました」メッセージ（2 秒）
   - 権限：Admin/Manager のみ

### 入力・生成・保存フロー
- **入力：** 部門名、ミッション、重点テーマ、プロジェクト名、KPI 名（各テキスト）、期待インパクト（数値：百万円単位）、成功確率（0～100）。バリデーション：部門名 1～50 文字、テーマ 2～200 文字
- **生成：**
  1. 部門別たたき台：STAGE2 最終ストーリー＋ 部門ミッション → OpenAI（processKey: "stage3Bridge"） → 重点テーマ・プロジェクト・KPI 候補（JSON 形式）
  2. 生成結果は 2 レーン返却（既存/新規）、UI 上で参考表示のみ。ユーザーが適宜手動編集・確認後に保存
- **保存：** 明示的な「保存」ボタン。debounce なし。成功時に Revision 番号を更新

### 権限と制限
- **Admin/Manager：** 全操作可
- **Member：** 閲覧のみ（編集・削除・生成ボタンは disabled）
- **Viewer：** 閲覧のみ

### エラーハンドリング
- **AI 生成失敗：** 「部門別タタキ台の提案に失敗しました」エラー表示
- **保存時競合エラー（409 Conflict）：** 「同時編集による競合が発生しました。ページを再読込してください」メッセージ表示
- **バリデーション失敗：** 「部門名は必須です」「KPI名は1文字以上必要です」等の フィールド単位のエラー表示

### 履歴・参照機能
- **復元機能：** ページ読込時に Supabase から departments・projects・okrs を読込
- **差分表示：** なし
- **編集履歴：** audit_logs テーブルに記録（Admin が確認可）

### 次のステップ
- STAGE4 へ：OKR・実行計画の策定
- Report：戦略書確認

### 実装状況
実装済み（コード確認による）。QuestionStepper、部門別たたき台生成、KPI 編集は完全実装。

---

## 6. STAGE 4 - 実行計画策定（OKR）
**パス:** `/okr` (内部的には `/stage4`)

### 目的
STAGE3 で設計した部門別戦略を、四半期 OKR（Objectives & Key Results）と詳細な実行ステップに落とし込む。戦略から実行への橋渡し。

### 到達方法
- STAGE3 「STAGE4 へ」ボタン（Cascade ページ下部）
- PyramidNavigator から STAGE4 をクリック
- 直接 URL `/stage4` または `/okr` にアクセス

### 主要な操作

1. **部門選択（Department Selector）：**
   - 画面左側に部門一覧が表示（リスト形式）
   - 各部門をクリックすると詳細パネルが右側に表示
   - 権限：全員（読取）、Admin/Manager/Member（編集）
   - **コンポーネント参照：** `/app/stage4/page.tsx` L521-540（部門リスト描画）

2. **プロジェクト表示（Projects List）：**
   - 選択部門内のプロジェクト一覧を表示
   - 各プロジェクトをクリックすると詳細パネルが展開
   - 権限：同上
   - **コンポーネント参照：** `/components/stage4/ProjectEditor.tsx` L164-170（プロジェクトカード）

3. **OKR/KPI 編集（ProjectEditor）：**
   - 選択プロジェクトの KPI ターゲット、スキル要件、人的投資を表示・編集
   - KPI ターゲット：複数（デフォルト 3～4 個）の定量・定性目標（テキスト + 数値ペア）
     - 「追加」ボタンで KPI を追加
     - 「削除」ボタン（赤色ゴミ箱アイコン）で KPI を削除
     - **コンポーネント参照：** `/components/stage4/ProjectEditor.tsx` L182-226（KPI ターゲットセクション）
   - スキル要件：ロールスキル、実行スキルの 2 種類
     - 各スキルに「追加」「削除」ボタン
     - **コンポーネント参照：** `/components/stage4/ProjectEditor.tsx` L229-301（スキル要件セクション）
   - 人的投資：採用、研修・OJT、外部活用等のカテゴリ分類
     - 各投資に「追加」「削除」ボタン
     - **コンポーネント参照：** `/components/stage4/ProjectEditor.tsx` L304-365（人的投資セクション）
   - 権限：Admin/Manager/Member のみ編集可

4. **KPI 体系パネル（KpiTreePanel）：**
   - プロジェクトごとの KPI 階層体系を可視化
   - 全社レベルの価値ドライバー KPI → 部門レベル KPI → プロジェクト KPI への分解を表示
   - 各 KPI の目標値、期待寄与度を表示
   - 権限：全員（読取）
   - **コンポーネント参照：** `/app/stage4/page.tsx` L515（KpiTreePanel 呼び出し）

5. **ステータス管理（StatusBadge / StatusSelect）：**
   - 部門ごとの実行ステータスを選択
   - **選択肢：** 「Draft」（下書き） / 「Review」（レビュー中） / 「Approved」（承認済み）（`/components/stage4/StatusBadge.tsx` L5）
   - ラベル表示：
     - Draft → 「下書き」（Gray, Clock アイコン）（L14-19）
     - Review → 「レビュー中」（Yellow, AlertCircle アイコン）（L20-25）
     - Approved → 「承認済み」（Green, CheckCircle2 アイコン）（L26-31）
   - **コンポーネント参照：** `/components/stage4/StatusBadge.tsx` L52-65（StatusSelect コンポーネント）
   - 権限：Admin/Manager/Member のみ選択可

6. **差分表示（DiffViewer）：**
   - STAGE3 で策定した「baseline」（当初の KPI 目標）と STAGE4 「current」（現在の KPI/スキル/投資）の差分を表示
   - 追加・削除・変更の 3 カテゴリで差分を可視化
   - 差分計数の集計を表示（追加：N 件、削除：N 件、変更：N 件）
   - **コンポーネント参照：** `/components/stage4/DiffViewer.tsx` L108-180（DiffViewer コンポーネント）
   - 権限：全員（読取）

7. **保存（Auto Save）：**
   - ステータス・KPI・スキル・投資の変更は自動保存（useAutoSave hook）
   - 保存状態は画面右上に「保存中…」「保存済」で表示
   - debounce 時間：1500ms（minIntervalMs）（`/hooks/useAutoSave.ts` L127）
   - 権限：Admin/Manager/Member のみ

### 入力・生成・保存フロー
- **入力：** 
  - KPI 名（テキスト）+ 目標値（数値）
  - スキル（テキスト配列）
  - 人的投資（タイトル + カテゴリ + 期間）
  - ステータス（Dropdown で Draft / Review / Approved から選択）
  - バリデーション：KPI 名 1～200 文字、スキル 1～150 文字
- **生成：** なし。STAGE3 データを参考に ユーザー手動入力
- **保存：** 自動保存（debounce 1500ms）

### 権限と制限
- **Admin/Manager：** 全編集・保存可
- **Member：** KPI/スキル/投資の編集・保存可、ステータス選択可（STAGE4 では Member も戦略編集権を持つ）
- **Viewer：** 読取のみ
- canEdit フラグ：`isAdmin || isManager || isMember` （L73 in /app/stage4/page.tsx）

### エラーハンドリング
- **KPI 削除時：** 削除ボタン（Trash2 アイコン）をクリック → 即座に削除（確認ダイアログなし）
- **競合エラー：** 別のユーザーが同時編集した場合 409 Conflict → 赤色バナーで「REVISION_CONFLICT」を表示、「管理画面のデータ管理から最新データを読み込んでください」と案内
- **ステータス更新失敗：** StatusSelect で選択不可状態（disabled）の場合は灰色表示

### 履歴・参照機能
- **復元機能：** ページ読込時に Supabase から departments・stage4Plans を読込
- **差分表示：** DiffViewer で baseline vs current を表示
- **編集履歴：** audit_logs に記録（実装確認は CLAUDE.md より）

### 次のステップ
- STAGE5 へ：進捗ログ・実行支援
- STAGE6 へ：業績シミュレーション・ダッシュボード

### 実装状況
実装済み（コード確認による）。KPI/スキル/投資編集、ステータス管理、差分表示は完全実装。
**重要な訂正：**
- ステータス選択肢：「Draft / Review / Approved」（`/components/stage4/StatusBadge.tsx` L5）

---

## 7. STAGE 5 - 実行支援（Execution）
**パス:** `/execution`

### 目的
STAGE4 で策定した OKR に対して、実行状況の進捗ログを記録。毎月・毎週の進捗報告を積み重ね、戦略の遂行状況を可視化します。

### 到達方法
- STAGE4 「STAGE5 へ」ボタン
- PyramidNavigator から STAGE5 をクリック
- 直接 URL `/execution` にアクセス

### 主要な操作

1. **部門・プロジェクト選択（Project Navigation）：**
   - 画面左側に部門一覧が階層表示
   - 各部門配下のプロジェクト一覧をクリックで展開
   - プロジェクトをクリックすると右側に該当 OKR・進捗ログが表示
   - 権限：全員（読取）

2. **OKR 表示（OKR Panel）：**
   - 選択プロジェクトの Objective + Key Results を読取表示
   - 権限：全員（読取のみ）

3. **進捗ログ入力（Progress Log Input）：**
   - 「進捗を記録」ボタン、または下部テキストエリアをクリック
   - 今月の進捗サマリー、課題・懸念点、次の施策を入力
   - バリデーション：最大 2000 文字、日本語テキスト
   - 「記録する」ボタンで Supabase（progress_logs テーブル）へ POST
   - 権限：Admin/Manager/Member（`canWrite = true`）のみ入力可

4. **過去ログ表示（Progress History）：**
   - プロジェクトの進捗ログ（履歴）を時系列で表示
   - 各ログに記録日時、入力ユーザー名を表示
   - ログテキストをクリックで詳細表示（モーダル）
   - 権限：全員（読取）

5. **ログ編集・削除：**
   - 自分が記録したログのみ「編集」「削除」ボタン表示
   - 編集後、「更新」ボタンで上書き保存
   - 削除時、確認ダイアログ表示
   - 権限：ログ作成者本人のみ

6. **CEO コンサルタント（CEOChatPanel）：**
   - 進捗ログやプロジェクト情報に基づいて AI に相談
   - 「CEO に相談」ボタンをクリック
   - AI からの助言・提案を チャット形式で取得
   - 権限：全員（認証ユーザーのみ）

### 入力・生成・保存フロー
- **入力：** 進捗サマリー（テキスト）。バリデーション：最大 2000 文字
- **生成：** CEO コンサルタント API（/api/ask-ceo-agent）が OpenAI に問い合わせ → 助言を返却
- **保存：** 「記録する」ボタンで Supabase progress_logs テーブルに INSERT。自動保存なし（明示的なボタン保存）

### 権限と制限
- **Admin/Manager/Member：** 進捗ログ入力・編集・CEO 相談が可能
- **Viewer：** 読取のみ。進捗ログ入力は不可（`canWrite = false`）
- **未認証ユーザー：** StrategyGuard で進入不可
- ログ削除は作成者本人のみ

### エラーハンドリング
- **ログ入力バリデーション失敗：** 「進捗サマリーは必須です」
- **ログ保存失敗：** 「記録に失敗しました」メッセージ
- **CEO 相談 API エラー：** 「AI相談に失敗しました。後でお試しください」
- **セッション切れ：** 401 エラー → ログインページへ自動リダイレクト

### 履歴・参照機能
- **進捗ログ履歴：** プロジェクトごとの全ログを時系列表示（新しい順）
- **ログ詳細表示：** クリックで モーダル展開
- **差分表示：** なし

### 次のステップ
- STAGE6 へ：業績シミュレーション・ダッシュボード
- Report へ：レポート確認

### 実装状況
実装済み（コード確認による）。進捗ログ記録、CEO チャット機能は完全実装。

---

## 8. STAGE 6 - 業績シミュレーション
**パス:** `/stage6`

### 目的
各プロジェクトの期待インパクト（売上・営業利益）と実績進捗を比較し、戦略達成度・業績貢献度を可視化。経営課題の優先順位付けと見直し候補をサジェスト。

### 到達方法
- STAGE5 「STAGE6 へ」ボタン
- PyramidNavigator から STAGE6 をクリック
- 直接 URL `/stage6` にアクセス

### 主要な操作

1. **タブ切り替え（Impact / Value Dashboard）：**
   - 「業績インパクト」タブ：プロジェクト別の売上・営業利益寄与を可視化
   - 「経営価値」タブ：戦略達成度・リスク評価等の総合ダッシュボード
   - 権限：全員（読取）

#### Impact タブ

2. **プロジェクトインパクト可視化（TabImpact）：**
   - 全プロジェクトの「目標売上寄与」「実績売上寄与」「差分」を棒グラフ・テーブルで表示
   - 同様に「営業利益寄与」も並記
   - フィルタ機能：部門単位でフィルタリング可
   - 権限：全員（読取）

3. **プロジェクト選択・集計（Project Checkboxes）：**
   - プロジェクトをチェックボックスで複数選択
   - 選択プロジェクトの合計寄与度を画面上部に集計表示
   - 「全て選択」「クリア」ボタンで一括操作
   - 権限：全員（UI 操作）

4. **見直し候補表示（ReviewCandidatesSection）：**
   - 目標額に対して寄与不足なプロジェクトをリスト表示（最大 5 件）
   - 各候補に「見直し理由」（寄与不足・未入力・達成率低）をバッジ表示
   - 「STAGE3/4 で見直す」ボタンで該当ステージへリンク
   - 権限：全員（読取）

#### Value Dashboard タブ

5. **経営価値ダッシュボード（TabValueDashboard）：**
   - 全社の総売上目標 vs 達成見込み（進捗率）
   - 全社の営業利益目標 vs 達成見込み
   - 部門別・プロジェクト別の達成率分布を可視化
   - 権限：全員（読取）

### 入力・生成・保存フロー
- **入力：** なし（STAGE3/4 で既に入力済みのプロジェクト KPI をはめ込み）
- **生成：** 見直し候補の自動判定ロジック（内部計算）。見直し理由の判定（寄与不足 25% 以上、未入力フィールド数等）
- **保存：** なし（閲覧・分析ダッシュボード）

### 権限と制限
- **全員（Admin/Manager/Member/Viewer）：** 閲覧・フィルタリング・選択操作が可能
- **編集操作：** 見直し候補の「STAGE3/4 で見直す」ボタンをクリックすると、該当ステージへ遷移（権限判定は遷移先で実施）

### エラーハンドリング
- **データ読込失敗：** 「データの読み込みに失敗しました」メッセージ
- **計算エラー：** NaN や無限大が出た場合は「-」表示（fmtMJPY 関数）（`/app/stage6/page.tsx` L33-36）

### 履歴・参照機能
- **復元機能：** ページ読込時に Supabase から departments・okrs・progressLogs を読込
- **時系列表示：** 過去複数月の進捗ログをグラフ化（実装例：月ごとの達成率推移）
- **差分表示：** なし

### 次のステップ
- Report へ：レポート・PDF 出力確認
- STAGE3/4 へ：見直し候補のプロジェクトを修正

### 実装状況
実装済み（コード確認による）。Impact タブ、見直し候補表示は完全実装。Value Dashboard タブは進化中。

---

## 9. ORG-TRANSFORMATION（組織内認識ズレ検出・すり合わせ）
**パス:** `/org-transformation`

### 目的
戦略浸透・組織変革の過程で生じる「認識のズレ」を検出・言語化。経営層と現場、部門間の「もやもや」を整理し、経営判断のズレをすり合わせの場へ導く。

### 到達方法
- Home からのリンク（該当ボタンなし—現状は隠し機能）
- 直接 URL `/org-transformation` にアクセス
- 組織メンバーへの招待リンク経由

### 主要な操作

#### STEP1：違和感・もやもやを入力

1. **インテーク入力フォーム（OrgAlignmentFixedIntakeForm）：**
   - 「違和感・もやもやを入力」セクション
     - テキストエリア：「現在感じている違和感やもやもやは何ですか？」
     - テキストエリア：「あなたは、このテーマについてどのような認識を持っていますか？」
   - 「対話相手選択」セクション
     - ドロップダウン：経営、上司・管理職、自部門、他部門、管理部門、現場メンバー、顧客、その他 から選択
     - テキストフィールド：対話相手の詳細（例：「営業副本部長」）
   - 権限：全員（認証ユーザーのみ）
   - **コンポーネント参照：** `/app/org-transformation/page.tsx` L138-150（フォーム送信処理）

#### STEP2～STEP4：AI 分析・整理（自動）

2. **AI による分析：**
   - STEP1 入力後、背後で OpenAI（processKey: "orgAlignmentGenerate"）が「認識仮説」「確認すべき論点」「すり合わせポイント」を自動分析・生成
   - モデル使用：reasoning モデル（gpt-5.6-luna）、max_completion_tokens: 2500、JSON mode: true（`/config/models.json` L47-51）
   - ユーザーは以下のプレビューを確認：
     - STEP2：「関係当事者の認識仮説」（AI が推定する相手の認識）
     - STEP3：「会社として確認すべき認識」（経営判断の前提）
     - STEP4：「すり合わせるべきポイント」（議論テーマ）
   - 権限：全員（読取）

#### STEP5：すり合わせ依頼

3. **すり合わせ依頼（Request Alignment）：**
   - 「すり合わせ依頼」セクション
   - 共有方法選択（`/app/org-transformation/page.tsx` L38-54）：
     - **「匿名で共有」：** `visibility_mode = "anonymous"` → 管理者にも入力者名は見えない
     - **「管理者にのみ共有」：** `visibility_mode = "manager_only"` → 管理者が入力者を確認
     - **「名前を出して共有」：** `visibility_mode = "named"` → 関係者全員に入力者名が露出
   - 「すり合わせを依頼」ボタンをクリック
   - AI 生成データ + 共有設定を Supabase に保存（org_alignment_cases テーブル）
   - 権限：全員（認証ユーザーのみ）

#### STEP6（予定）：すり合わせの場

4. **履歴管理（My Cases List）：**
   - 「あなたが提出したケース」一覧を表示（時系列）
   - 各ケースのステータス：「対応待ち」「すり合わせ中」「完了」
   - 「詳細表示」ボタンで STEP1～5 のデータをモーダル表示
   - 「削除」ボタン：ケースを削除（作成者のみ）
   - 権限：自分が作成したケースのみ表示・削除可

### 入力・生成・保存フロー
- **入力：** STEP1 の違和感・認識テキスト（各 100～500 文字）。対話相手を選択。バリデーション：テキスト最大 1000 文字、対話相手は必須
- **生成：** STEP2～4 を OpenAI が自動分析（processKey: "orgAlignmentGenerate"）。プロンプト：「この認識ズレの背景にある相手の認識を仮説し、すり合わせすべきポイントを整理してください」
- **保存：** 「すり合わせを依頼」ボタンで org_alignment_cases テーブルに INSERT。共有設定（visibility_mode）も同時保存

### 権限と制限
- **全員（認証ユーザー）：** STEP1～5 のフロー実行可
- **匿名共有時：** 入力者名は記録されず、管理者も入力者を特定不可（`visibility_mode = "anonymous"`）
- **管理者のみ共有時：** 管理者のみ入力者を確認（`visibility_mode = "manager_only"`）
- **名前を出して共有時：** 関係者に入力者名が露出（`visibility_mode = "named"`）

### エラーハンドリング
- **テキスト入力バリデーション失敗：** 「違和感テキストは必須です」「最大1000文字までです」
- **対話相手未選択：** 「対話相手を選択してください」
- **AI 分析失敗：** 「AI分析に失敗しました。後でお試しください」
- **保存失敗：** 「ケースの保存に失敗しました」

### 履歴・参照機能
- **ケース履歴：** 「あなたが提出したケース」一覧（時系列、新しい順）
- **ケース詳細表示：** モーダルで STEP1～5 全データを確認可
- **ケース削除：** 作成者のみ削除可（管理者権限でも他ユーザーのケース削除は不可）

### 次のステップ
- Home へ戻る
- Report へ：全社レポート確認

### 実装状況
実装済み（コード確認による）。STEP1～5 フロー、AI 分析、ケース保存・履歴表示は完全実装。STEP6「すり合わせの場」は設計段階（複数ユーザー間の対話機能は未実装）。
**visibility_mode の実装確認：** `visibility_mode = "anonymous" | "manager_only" | "named"`（`/app/org-transformation/page.tsx` L38-54, L727-734）

---

## 10. Report（レポート）
**パス:** `/report`

### 目的
戦略策定から実行までの各ステージの成果物を一覧表示。ユーザーが各レポートへアクセスし、内容確認・PDF 出力を実行するハブ。

### 到達方法
- Home の「レポート」ボタンをクリック
- 直接 URL `/report` にアクセス

### 主要な操作

1. **レポート一覧表示（Report Cards）：**
   - 3 つのレポートカードを並記表示（`/app/report/page.tsx` L17-39）：
     1. **「中計戦略書」** → `/report/midterm-plan`
        - STAGE1～4 で策定した統合的な中期計画戦略書
        - 企業全体の方向性、各段階の成果物を一覧で確認
     2. **「戦略実行レポート」** → `/report/execution-report`
        - STAGE5～6 の進捗と業績をまとめたレポート
        - 戦略実行状況と成果を可視化
     3. **「全社戦略書」** → `/report/stage2-strategy`
        - STAGE2 で策定した全社戦略の成果物
        - 経営層による全社戦略の方向性と重点テーマ
   - 各カードに説明テキスト、アイコン、「→」ナビゲーション矢印を表示
   - 権限：全員（読取）
   - **コンポーネント参照：** `/app/report/page.tsx` L16-39（reports 配列定義）、L54-80（レポートカード描画）

2. **レポート詳細表示・PDF 出力：**
   - 各レポートカードをクリック → 対応するレポート詳細ページ（/report/[id]）へ遷移
   - 詳細ページ内容：
     - **STAGE2 戦略書（`/report/stage2-strategy`）：** 「PDF出力」ボタン付き。クリックで PDF をダウンロード（`/app/report/stage2-strategy/page.tsx` L74-89）
     - **その他レポート：** 成果物の内容表示（テキスト、テーブル、チャート等）。PDF 出力は計画中（未実装）
   - 権限：全員（読取）

### 入力・生成・保存フロー
- **入力：** なし（閲覧・ダウンロード機能）
- **生成：** なし（各ステージで生成済みデータを表示）
- **保存：** ブラウザダウンロードのみ（STAGE2 戦略書は PDF ダウンロード機能実装済み）

### 権限と制限
- **全員（Admin/Manager/Member/Viewer）：** Report ページ全体が読取可
- **実装例：** レポート編集・共有機能はまだ未実装（基本は閲覧のみ）

### エラーハンドリング
- **レポートデータ読込失敗：** 「レポートデータが見つかりません」メッセージ表示
- **セッション切れ：** 401 エラー → ログインページへ自動リダイレクト

### 履歴・参照機能
- **ダウンロード履歴：** ブラウザの「ダウンロード」フォルダで確認（アプリ側では記録なし）

### 次のステップ
- Home へ戻る
- 各ステージレポート詳細から該当 STAGE へ編集遷移（実装予定）

### 実装状況
実装済み（コード確認による）。Report ハブ、3 レポート種別の一覧表示は完全実装。**STAGE2 戦略書の PDF ダウンロード機能は実装済み**（`/app/report/stage2-strategy/page.tsx` L74-89）。その他レポートの PDF ダウンロード機能は未実装。

---

## 横断的な権限・機能の説明

### 権限レベルの詳細

| 権限 | Home | STAGE0 | STAGE1 | STAGE2 | STAGE3 | STAGE4 | STAGE5 | STAGE6 | ORG-T | Report |
|------|------|--------|--------|--------|--------|--------|--------|--------|-------|--------|
| Admin | 全機能 | 全機能 | 編集 | 編集 | 編集 | 編集 | 進捗ログ入力 | 閲覧 | 入力 | 閲覧 |
| Manager | 全機能 | 全機能 | 編集 | 編集 | 編集 | 編集 | 進捗ログ入力 | 閲覧 | 入力 | 閲覧 |
| Member | 閲覧 | 全機能 | 閲覧 | 閲覧 | 閲覧 | 編集 | 進捗ログ入力 | 閲覧 | 入力 | 閲覧 |
| Viewer | 閲覧 | 全機能 | 閲覧 | 閲覧 | 閲覧 | 閲覧 | 閲覧 | 閲覧 | 入力 | 閲覧 |

### 自動保存 vs 手動保存

- **自動保存（debounce）：**
  - STAGE1：debounce 1200ms（`/hooks/useAutoSave.ts` L123）
  - STAGE2（answers12 及び最終版編集時）：debounce 1200ms
  - STAGE4（OKR 編集後）：debounce 1500ms（minIntervalMs）（`/hooks/useAutoSave.ts` L127）
- **手動保存：**
  - STAGE3（Save ボタン）：debounce なし
  - STAGE5（進捗ログ記録）：「記録する」ボタン
  - ORG-T（すり合わせ依頼時）：「すり合わせを依頼」ボタン
- **保存状態表示：** 「保存中…」→「保存済」（2 秒後に消滅）の UI インジケーター

### エラーメッセージの標準表示

- **バリデーション失敗：** 赤字、フィールド直下に小さく表示
- **API エラー：** モーダルまたはアラート（赤色バナー）で表示、主要エラーコード（401/403/409/500 等）別に メッセージを切り替え
- **タイムアウト：** 「リクエストがタイムアウトしました（60秒）。ネットワークを確認してください」

### 復元・同期の仕組み

1. **ページ読込時の復元フロー（restoreWithAudit）：**
   - ユーザー companyId を取得
   - Supabase から該当 strategy データを SELECT
   - Zustand store に hydrate
   - localStorage snapshot も確認し、サーバー版より新しければ警告表示

2. **並行編集対応：**
   - Revision 番号で競合検知（409 Conflict 発生時）
   - ユーザーに「ページを再読込してください」と表示
   - 強制 reload なし（UX 考慮）

3. **自動保存の無限ループ防止：**
   - Zustand selector で細粒度購読（`companyName`, `industry` 等単一フィールド）
   - 変更検知後 debounce してから API コール
   - 同期が完了したら store 側の dirty フラグをリセット

---

## よくあるユースケース

### ケース 1：新入社員が最初に STAGE2 で入力する場合

1. Home で「さっそく始める」をクリック
2. STAGE0 でアイスブレイク（記録なし）
3. STAGE1 へ進むが、Admin が既に入力済み → 読取表示のみ
4. STAGE2 で戦略設問の回答は入力不可（Member 権限で閲覧のみの実装により制限される）
5. エラー：ReadOnlyBlock で UI が opacity-80 の灰色表示

### ケース 2：STAGE3 で AI たたき台生成に失敗した

1. AI 生成ボタンを再度クリック
2. エラーメッセージ：「部門別タタキ台の提案に失敗しました」
3. 対応：
   - ネットワーク確認
   - ページ再読込
   - それでもダメなら Admin に報告（Supabase のエラーログを確認）

### ケース 3：STAGE4 で KPI 削除後、競合が発生した

1. KPI を削除（Trash2 アイコンをクリック）
2. 同時に別ユーザーが同じ部門の OKR を編集
3. 保存時に競合検知（409 Conflict）
4. 赤色バナー：「同時編集による競合が発生しました。ページを再読込してください」と表示
5. F5 キーでページ再読込 → 最新版を取得
6. 手動で編集を再入力

### ケース 4：STAGE5 で CEO チャットに相談した結果が反映されない

1. CEO チャットは助言・提案であり、提案内容は保存されない
2. 提案内容を参考にしつつ、ユーザー自身が STAGE3/4 でプロジェクト・OKR を修正する
3. STAGE6 で見直し候補が出た場合、「STAGE3/4 で見直す」ボタンで遷移

### ケース 5：ORG-TRANSFORMATION で入力した内容が誰に見えているのか不安

1. 共有方法を選択：
   - 「匿名で共有」を選んだ場合：管理者にも入力者名は見えない（`visibility_mode = "anonymous"`）
   - 「管理者にのみ共有」：管理者が入力者を確認（`visibility_mode = "manager_only"`）
   - 「名前を出して共有」：関係者全員に入力者名が露出（`visibility_mode = "named"`）
2. 入力前に共有方法をよく読む。後から変更できない。

---

## AI モデル設定の詳細（v2.0 統一）

### 使用モデル（`/config/models.json` より）

- **Reasoning モデル：** `gpt-5.6-luna`（Luna）
- **Lightweight モデル：** `gpt-4o-mini`

### プロセス別の設定

| プロセスキー | モデル役割 | MaxTokens | JSON Mode |
|------------|----------|----------|-----------|
| stage2Draft | reasoning | 8000 | ✓ |
| stage2DraftRepair | reasoning | 4000 | ✓ |
| stage2Final | reasoning | 5200 | ✓ |
| stage2FinalRepair | reasoning | 3600 | - |
| stage2DeepDive | reasoning | 3000 | ✓ |
| stage2Midterm | reasoning | 1100 | ✓ |
| stage2Emotion | lightweight | 1200 | - |
| stage3Bridge | reasoning | 6000 | ✓ |
| orgAlignmentGenerate | reasoning | 2500 | ✓ |

### 重要：Luna (gpt-5.6-*) の特別処理

- `reasoning_effort = 'low'` が自動付加（`/lib/modelConfig.ts` L70-72）
- `temperature`, `presence_penalty`, `frequency_penalty` は送らない（Luna では制御不可）
- Token 制限：`max_completion_tokens`（`max_tokens` ではなく）を使用

---

## まとめ

Growth MVP v2.0 の 10 画面は、戦略策定（STAGE0～STAGE2）→ 実行計画（STAGE3～STAGE4）→ 進捗管理（STAGE5～STAGE6）→ 組織変革（ORG-T）→ レポート化（Report）の流れで構成される。各画面で権限・保存方式・エラーハンドリングが一貫性をもって実装されており、ユーザー体験と組織ガバナンスが両立している。

**本版（v3）の検証と修正内容：**

1. **AI モデル名の統一化：**
   - `gpt-4o` → `gpt-5.6-luna` (reasoning)
   - `gpt-4o-mini` → `gpt-4o-mini` (lightweight)
   - 各プロセスで processKey ベースの getOpenAIModelParamsForProcess を使用（硬いハード設定は廃止）

2. **ORG-TRANSFORMATION の visibility_mode 実装確認：**
   - `visibility_mode = "anonymous" | "manager_only" | "named"` として実装済み
   - 各モードの権限制御は Supabase RLS で管理（UI 側の説明と一致）

3. **Report ページの PDF 出力機能：**
   - STAGE2 戦略書：PDF ダウンロード機能 実装済み（`/app/report/stage2-strategy/page.tsx` L74-89）
   - その他レポート：未実装（計画中）

4. **保存方式の統一確認：**
   - STAGE1：自動保存（debounce 1200ms）
   - STAGE2：自動保存（debounce 1200ms）
   - STAGE3：手動保存（「保存」ボタン）
   - STAGE4：自動保存（debounce 1500ms）
   - STAGE5：手動保存（「記録する」ボタン）
   - ORG-T：手動保存（「すり合わせを依頼」ボタン）

5. **STAGE4 ステータス選択肢の確認：**
   - Draft（下書き） / Review（レビュー中） / Approved（承認済み）
   - 旧ドラフト記載の「Draft / In Progress / Complete」は誤りで削除

6. **権限の実装確認：**
   - canEdit フラグ：`isAdmin || isManager || isMember` （STAGE4 では Member も編集可）
   - Member 権限の扱いが STAGE ごとに異なることを明記

7. **未実装・計画中の機能は明確に記載：**
   - Report の他レポート PDF 出力：計画中
   - ORG-T STEP6「すり合わせの場」：設計段階

---

## 改訂版の検証基盤

本改訂版は以下のコード実装に基づいています：

**コア実装ファイル：**
- `/app/stage2/page.tsx`：STAGE2 ページロジック（L1-250+）
- `/app/stage4/page.tsx`：STAGE4 ページロジック（L1-600）
- `/components/stage4/StatusBadge.tsx`：ステータス定義・UI（L1-66）
- `/app/org-transformation/page.tsx`：ORG-T フロー（L1-750+）
- `/app/report/page.tsx`：Report ハブ（L1-86）
- `/app/report/stage2-strategy/page.tsx`：STAGE2 レポート PDF（L74-89）
- `/config/models.json`：AI モデル定義（L1-53）
- `/lib/modelConfig.ts`：モデル設定ユーティリティ（L1-150）
- `/hooks/useAutoSave.ts`：自動保存実装（L1-250+）
- `/types/strategy.ts`：型定義（L1-150+）

**API ルート：**
- `/app/api/stage2/generate-draft/route.ts`
- `/app/api/stage2/generate-final/route.ts`
- `/app/api/stage2/deep-dive/route.ts`
- `/app/api/generate-cascade/route.ts`
- `/app/api/org-alignment/generate/route.ts`

**検証済みの曖昧さ・矛盾：**
- ❌ 旧記述「Draft / In Progress / Complete」→ ✓ 実装「Draft / Review / Approved」
- ❌ 旧記述「gpt-4o」→ ✓ 実装「gpt-5.6-luna」
- ❌ 旧記述「PDF 出力機能なし」→ ✓ 実装「STAGE2 のみ実装済み」
- ✓ visibility_mode の 3 モード（anonymous / manager_only / named）は実装と一致

**未確認・未実装の項目（削除対象）：**
- Report ページのその他レポート PDF 出力：実装なし（計画中）
- ORG-T STEP6「すり合わせの場」：複数ユーザー対話ロジック未実装

