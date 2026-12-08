# PR #58 本番反映報告（STAGE6 drawMonth 検証・2026-12-08）

## 結果

- PR #58（`codex/phase5-finance-rpc-validation`、head `9aa3d3c0`）を squash マージした（main `658b28e9`）。
- migration `20261210000000_stage6_draw_month_guard.sql` を本番 Supabase に適用した（経営者の承認後）。
- Vercel は main の該当コミットで success。
- 既存データの書換え・削除、権限制御の変更、サービス停止は行っていない。

## 確認項目

| 項目 | 結果 |
|---|---|
| PR と main の整合 | merge-base は main `0ed73d97`。PR の変更は 6 ファイル（migration、テスト、precheck、postcheck、rollback、dry-run テスト）。`mergeStateStatus` は CLEAN |
| migration・切り戻し SQL のレビュー | `BEGIN`〜`COMMIT`。変更時のみ検証（既存の未変更値は通す）。切り戻しはトリガーと補助関数のみ削除し、データは変えない |
| 全体 Jest（head `9aa3d3c0`） | スイート：679 件中 成功 659（うち focused 4）、スキップ 20、失敗 0。テスト：8,401 件中 成功 8,336、pending 63、todo 2、失敗 0 |
| Vercel チェック | PR head の Vercel は success。main の `658b28e9` も success |
| 事前確認 SQL（読み取り専用） | `csv_finance_data` は jsonb。無効な drawMonth は 0 件 |
| 直前バックアップ | `prestage6drawmonth-20261208-20261208-085903`。往復検証 True、ロールダンプ True、平文 SHA-256 一致、TOC 1061 エントリ |
| migration 適用 | SHA-256 `ee1ef7ecce0df5b175578aa2f1c7dc0648f442be36c75ae3a163367f56057170` を照合してから `Apply` モードで実行。`COMMIT` 成功 |
| 事後確認 | トリガー `trg_stage6_new_loan_draw_month_guard` が有効（`O`）。補助関数は `anon`・`authenticated` とも実行不可 |
| 移行履歴 | `20261210000000`（`stage6_draw_month_guard`）を 1 行記録（PHASE3 と同じ形式） |

## 注意点

- precheck の無効値確認は、`WHERE` 句の OR 条件で `::numeric` キャストに到達する前に型判定が効く前提で書かれている。現行データでは 0 件で問題は出ていない。将来の再利用時は `CASE` での保護を推奨する。
- migration の適用は `supabase/migrations` のファイルを SHA-256 で照合した。承認時の内容と一致している。
- `backup-prod.ps1` に `Query`（読み取り専用を `default_transaction_read_only=on` で強制）と `Apply`（SHA-256 照合必須）のモードを追加した。リポジトリ外のスクリプトである。
