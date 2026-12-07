-- Roll back only the drawMonth validation trigger and its private helpers.
-- This does not alter strategy_data rows or revisions.
BEGIN;

DROP TRIGGER IF EXISTS trg_stage6_new_loan_draw_month_guard ON public.strategy_data;
DROP FUNCTION IF EXISTS public.guard_stage6_new_loan_draw_month();
DROP FUNCTION IF EXISTS public.stage6_finance_plan_from_csv(jsonb);

COMMIT;
