# DB 変更履歴

本番 Supabase への適用状況を記録する。適用は石原が SQL Editor で行い、適用後にこの表を更新する。

| 日付 | 対象 | 内容 | ファイル | 本番適用 | 切り戻し |
| --- | --- | --- | --- | --- | --- |
| 2026-12-06 | 7関数（stage4_plan_documents_guard、stage3_confirm_strategy_book、org_alignment 系5関数） | 業務上の競合を SQLSTATE 40001 から PT409 に変更（PostgREST の無限再試行対策）。本文のエラーコード以外は変更しない | `supabase/migrations/20261206000000_pt409_business_conflict_codes.sql` | 未適用（石原の実行待ち） | `supabase/manual/20261206_pt409_rollback.sql`（40001 に戻すため最終手段） |
| 2026-12-06 | 同上 | 適用前確認・適用後確認・CPU 測定の SQL | `supabase/manual/20261206_pt409_precheck.sql`、`_postcheck.sql`、`_cpu_check.sql` | 読み取りのみ | — |
| 2026-12-06 | pending（未適用） | stage4 / stage3 の関数定義を PT409 に変更（20261110、20261112、20261113） | `supabase/pending/` | 未適用 | — |

## 注意

- 40001 を含む旧 rollback（`supabase/pending/20261113_stage4_use_draft_rollback.sql`、`supabase/manual/20261204_org_alignment_manual_topic_creation_rollback.sql`）は、PT409 の移行後に実行しない。冒頭に警告を付けてある。
- PR #35 の財務実績 DB ガード（`supabase/pending/20261206_stage5_finance_actuals_guard.sql`）は、CPU 高負荷の解消を確認するまで適用を保留する。
