-- 【読み取り専用】財務実績DBガードの主要な確認結果を1行にまとめる（SQL Editor で最後の結果だけが表示される場合の確認用）。
-- 期待値：function1_exists・function2_exists・trigger_enabled・migration_20261206000100_recorded がすべて true、strategy_count は適用前と同じ。

SELECT
  to_regprocedure('public.stage5_finance_actual_entries(jsonb,jsonb)') IS NOT NULL AS function1_exists,
  to_regprocedure('public.stage5_guard_finance_actual_entries()') IS NOT NULL AS function2_exists,
  EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.strategy_data'::regclass
      AND tgname = 'stage5_finance_actual_entries_guard'
      AND NOT tgisinternal
      AND tgenabled = 'O'
  ) AS trigger_enabled,
  EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261206000100'
  ) AS migration_20261206000100_recorded,
  (SELECT count(*) FROM public.strategy_data) AS strategy_count,
  now() AS checked_at;
