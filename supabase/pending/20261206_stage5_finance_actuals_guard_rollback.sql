begin;
drop trigger if exists stage5_finance_actual_entries_guard on public.strategy_data;
drop function if exists public.stage5_guard_finance_actual_entries();
drop function if exists public.stage5_finance_actual_entries(jsonb, jsonb);
commit;
