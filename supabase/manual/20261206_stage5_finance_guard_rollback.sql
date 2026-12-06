-- 【切り戻し】PR #35 財務実績DBガードを外す。既存の戦略データ・財務実績は削除しない（トリガーと関数のみ）。
-- 切り戻し後は、財務実績の書き換えを API 以外の経路でも止められなくなる点に注意。
begin;
drop trigger if exists stage5_finance_actual_entries_guard on public.strategy_data;
drop function if exists public.stage5_guard_finance_actual_entries();
drop function if exists public.stage5_finance_actual_entries(jsonb, jsonb);
delete from supabase_migrations.schema_migrations where version = '20261206000100';
commit;
