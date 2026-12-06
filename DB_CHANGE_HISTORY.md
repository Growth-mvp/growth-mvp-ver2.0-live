# DB 変更履歴

本番 Supabase への適用状況を記録する。適用は石原が SQL Editor で行い、適用後にこの表を更新する。

| 日付 | 対象 | 内容 | ファイル | 本番適用 | 切り戻し |
| --- | --- | --- | --- | --- | --- |
| 2026-12-06 | 7関数（stage4_plan_documents_guard、stage3_confirm_strategy_book、org_alignment 系5関数） | 業務上の競合を SQLSTATE 40001 から PT409 に変更（PostgREST の無限再試行対策）。本文のエラーコード以外は変更しない | `supabase/migrations/20261206000000_pt409_business_conflict_codes.sql` | 適用済み（2026-12-06、石原が実行。PR #36 で main に反映） | `supabase/manual/20261206_pt409_rollback.sql`（40001 に戻すため最終手段） |
| 2026-12-06 | 同上 | 適用前確認・適用後確認・CPU 測定・移行履歴の確認 SQL | `supabase/manual/20261206_pt409_precheck.sql`、`_postcheck.sql`、`_cpu_check.sql`、`20261206_migration_history_check.sql` | 読み取りのみ | — |
| 2026-12-06 | pending（未適用） | stage4 / stage3 の関数定義を PT409 に変更（20261110、20261112、20261113） | `supabase/pending/` | 未適用（移行の内容は本番に反映済みの定義と同じ） | — |
| 2026-12-06 | PR #35 財務実績 DB ガード（トリガー stage5_finance_actual_entries_guard、関数2つ） | 認証済みの直接書き込みで財務実績を変えることを拒否し、API 経由に限る。既存行は書き換えない | `supabase/manual/20261206_stage5_finance_guard_apply.sql`（本文は `supabase/pending/20261206_stage5_finance_actuals_guard.sql` と同一） | 未適用（石原の承認後に実行。CPU 改善の確認後） | `supabase/manual/20261206_stage5_finance_guard_rollback.sql` |

## 本番適用の結果（PT409 移行）

| 指標 | 適用前 | 適用後 |
| --- | --- | --- |
| CPU 使用率 | 79.78％ | 3.15％（削減率 96.05％） |
| set_config の実行頻度 | 約1,591回／秒 | 0回／秒 |
| ロールバック増加（約52秒間） | — | 0回（同期間の正常コミット 28回） |
| ネットワーク転送量 | 506KB/s | 32.5KB/s |
| DB 接続数 | 14 | 6 |
| メモリコミットメント | 1.28GB（SEVERE） | 1.23GB（WARNING） |
| CPU 高負荷警告 | あり | 消失 |

- Compute 増強、DB 再起動、接続の強制終了は実施していない。
- メモリ警告（WARNING）は継続観察とし、現段階では Compute 増強を行わない。

## 注意

- 40001 を含む旧 rollback（`supabase/pending/20261113_stage4_use_draft_rollback.sql`、`supabase/manual/20261204_org_alignment_manual_topic_creation_rollback.sql`）は、PT409 の移行後に実行しない。冒頭に警告を付けてある。
- PR #35 の財務実績 DB ガードは、CPU 改善を確認した後、石原の承認を得てから適用する（適用前確認・適用・適用後確認・CPU 比較の SQL は準備済み）。
- 財務ガードは、認証済みの UI 保存が財務実績を変えない限り通る想定。適用後は、STAGE4・STAGE5 で実績を登録し、戦略の通常保存（実績を変えない編集）が失敗しないことを確認する。
