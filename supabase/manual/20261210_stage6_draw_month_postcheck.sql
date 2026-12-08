-- READ ONLY. Run after applying 20261210000000_stage6_draw_month_guard.sql.
BEGIN TRANSACTION READ ONLY;

SELECT t.tgname, t.tgenabled, p.proname AS trigger_function,
       pg_get_triggerdef(t.oid) AS trigger_definition
FROM pg_trigger t
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE t.tgrelid = 'public.strategy_data'::regclass
  AND t.tgname = 'trg_stage6_new_loan_draw_month_guard'
  AND NOT t.tgisinternal;

SELECT has_function_privilege('anon', 'public.stage6_finance_plan_from_csv(jsonb)', 'EXECUTE') AS anon_can_call_helper,
       has_function_privilege('authenticated', 'public.stage6_finance_plan_from_csv(jsonb)', 'EXECUTE') AS authenticated_can_call_helper,
       has_function_privilege('anon', 'public.guard_stage6_new_loan_draw_month()', 'EXECUTE') AS anon_can_call_trigger_function,
       has_function_privilege('authenticated', 'public.guard_stage6_new_loan_draw_month()', 'EXECUTE') AS authenticated_can_call_trigger_function;

-- Run the separate 20261210_stage6_draw_month_precheck.sql to inspect all
-- current rows; this check deliberately does not rewrite any existing value.

ROLLBACK;
