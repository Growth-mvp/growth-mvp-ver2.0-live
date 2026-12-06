# PostgREST 無限再試行と CPU 高負荷の修正報告（PT409）

## 1. 事象

本番 Supabase で、CPU 使用率が約 79.78% で継続した。`service_role` の `set_config` が累計約 13 億回、ロールバックが累計約 13 億回に達していた。`stage4_plan_documents` の UPDATE で接続が aborted 状態になっていた。

## 2. 原因

- 業務上の版番号不一致・状態不一致を、関数が SQLSTATE 40001（serialization_failure）で通知していた。
- PostgREST は 40001 を一時的な障害とみなして再試行する。1回の API 要求が多数のトランザクションに分かれ、CPU とロールバックを消費した。
- 対象は、stage4 の保存先ガードのほか、stage3 の確定と組織変革の 5 関数で、計 12 か所。
- Supabase KB（high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions）の記述と一致する。

## 3. 修正

- DB：`supabase/migrations/20261206000000_pt409_business_conflict_codes.sql`
  - 業務上の競合 12 か所を `PT409` に変更した（PostgREST は HTTP 409 として返し、再試行しない）。
  - 関数本文のエラーコード以外は変更していない。権限・所有者・SECURITY DEFINER・search_path も変えていない。
  - 元の定義（HEAD の pending / migrations）と、エラーコードを除いて 7/7 関数が一致することを機械的に確認した。
- PostgreSQL 自身の serialization_failure は変更していない。
- アプリ：`PT409` と `40001` の両方を 409 の競合として扱う（移行前後どちらでも動く）。
  - `lib/stage4/plan/planGatewaySupabase.ts`、`eval/db/pgliteGateway.ts`
  - `app/api/org-alignment/` の 3 ルート
- 競合時の応答：`planService.saveUserEdits`、`planTransitions` は、gateway が競合を返したとき保存失敗ではなく最新状態を読み直して競合として返す。
- pending SQL（20261110、20261112、20261113）も同じく PT409 に変更した。後日適用しても 40001 は復活しない（テストで確認）。
- 旧 rollback 2 本に、40001 を含むことと適用禁止の警告を付けた。

## 4. 検証

- jest：関連スイート 93 件、1086 件合格（migration の静的テストを追加）。
- PGlite：org-topic-publication 118/118、plan-db-check 84/84、stage3-db-check 23/23。migration 適用後に PT409 を確認する項目を追加した。
- 型チェック：変更ファイルに新規エラーなし（既存の型エラーは別件）。

## 5. 本番適用

手順は `supabase/manual/20261206_pt409_precheck.sql` から順に実施する。

1. 事前確認 SQL を実行し、現行定義の全文を保存する。
2. 保存した全文の `PT409` を `40001` に読み替えた本文が、`20261206_pt409_rollback.sql` の本文と一致することを確認する。不一致なら適用せず報告する。
3. migration SQL を SQL Editor で実行する（BEGIN/COMMIT 付き、履歴登録を含む）。
4. 事後確認 SQL を実行する。
5. `20261206_pt409_cpu_check.sql` を適用前後で同じ条件で実行し、set_config の秒間回数、rollback の秒間増加、接続状態、メモリを比較する。
6. 停止しない場合のみ、特定の aborted 接続の pid を指定して終了する（石原の承認を得る）。接続の一括終了やプロジェクト全体の再起動は行わない。

## 6. 本番適用の結果（2026-12-06）

- 石原が migration（`20261206000000`）を本番に適用した。適用後、7 関数・12 か所で 40001 が 0 件、PT409 が 12 件になっている。所有者・SECURITY DEFINER・search_path は適用前後で一致。
- 改善実績：

| 指標 | 適用前 | 適用後 |
| --- | --- | --- |
| CPU 使用率 | 79.78％ | 3.15％（削減率 96.05％） |
| set_config の実行頻度 | 約1,591回／秒 | 0回／秒 |
| ロールバック増加（約52秒間） | — | 0回（同期間の正常コミット 28回） |
| ネットワーク転送量 | 506KB/s | 32.5KB/s |
| DB 接続数 | 14 | 6 |
| メモリコミットメント | 1.28GB（SEVERE） | 1.23GB（WARNING） |
| CPU 高負荷警告 | あり | 消失 |

- Compute 増強、DB 再起動、接続の強制終了は行っていない。異常な再試行は、DB 修正のみで停止した。
- メモリ警告（WARNING）は継続観察とする。

## 7. PR #35 財務実績 DB ガードの本番適用結果（2026-12-06）

- 石原が `20261206_stage5_finance_guard_apply.sql`（pending 本文と同一）を本番に適用した。移行履歴 `20261206000100` を記録済み。
- 確認結果：関数1・関数2・トリガー（有効）が存在。戦略の件数は 12 件で、適用前後で変化なし。
- 測定（UTC）：

| 時刻 | xact_commit | xact_rollback | set_config 実行回数 |
| --- | --- | --- | --- |
| 04:35:17（適用前） | 41,070,186 | 1,305,527,339 | 1,305,391,606 |
| 04:39:13（適用後） | 41,070,394 | 1,305,527,340 | 1,305,391,606 |

- 約236秒間で、正常コミット 208 回、ロールバック 1 回、対象 set_config 0 回。異常な再試行は再発していない。

## 8. 残課題・未検証事項

- 本番 UI の動作確認（未実施）：STAGE4・STAGE5 で実績を登録し、実績を変えない通常の戦略保存が失敗しないことを確認する。
- CPU・メモリの継続観察：メモリ WARNING（1.23GB）は継続観察とし、現段階では Compute 増強を行わない。
- 直接の発生源となった API 要求は未特定。ただし再試行は停止し、再発の兆候はない（API Gateway のログ確認は任意）。
- 旧 rollback（40001 を含むもの）は残存。実行しないことを運用で担保する。
- PR #35 の worktree（`C:/dev/growth-shift-pr35`）には main に未統合のコミットがあるため、内容を確認するまで削除しない。
