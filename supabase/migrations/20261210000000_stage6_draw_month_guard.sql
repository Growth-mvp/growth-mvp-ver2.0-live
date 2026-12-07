-- Validate the STAGE6 loan execution month for every strategy_data write path.
-- Missing and JSON null values retain the existing "unspecified" behavior.
-- Existing unchanged legacy values are not rewritten or allowed to block
-- unrelated strategy saves; changed finance plans are validated atomically.
BEGIN;

DO $precheck$
BEGIN
  IF to_regclass('public.strategy_data') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema='public' AND table_name='strategy_data'
         AND column_name='csv_finance_data' AND data_type='jsonb'
     ) THEN
    RAISE EXCEPTION 'strategy_data.csv_finance_data jsonb is required';
  END IF;
END;
$precheck$;

CREATE OR REPLACE FUNCTION public.stage6_finance_plan_from_csv(p_csv jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  v_value jsonb := p_csv;
  v_key text;
  v_key_count integer;
  v_depth integer := 0;
BEGIN
  -- Match the application's legacy csv_finance_data unwrapping rules.
  WHILE v_depth < 100 LOOP
    v_depth := v_depth + 1;
    IF jsonb_typeof(v_value) = 'array' AND jsonb_array_length(v_value) = 1 THEN
      v_value := v_value -> 0;
    ELSIF jsonb_typeof(v_value) = 'object' THEN
      SELECT min(key), count(*)::integer INTO v_key, v_key_count
      FROM jsonb_object_keys(v_value) AS keys(key);
      IF v_key_count <> 1 THEN
        EXIT;
      END IF;
      IF v_key !~ '^[0-9]+$' THEN
        EXIT;
      END IF;
      v_value := v_value -> v_key;
    ELSE
      EXIT;
    END IF;
  END LOOP;

  IF jsonb_typeof(v_value) = 'object' THEN
    RETURN v_value -> 'financePlanAssumptions';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.stage6_finance_plan_from_csv(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_stage6_new_loan_draw_month()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_plan jsonb;
  v_old_plan jsonb;
  v_loans jsonb;
  v_loan jsonb;
  v_month jsonb;
  v_month_number numeric;
  v_index bigint;
BEGIN
  v_plan := public.stage6_finance_plan_from_csv(NEW.csv_finance_data);
  IF TG_OP = 'UPDATE' THEN
    v_old_plan := public.stage6_finance_plan_from_csv(OLD.csv_finance_data);
    IF v_plan IS NOT DISTINCT FROM v_old_plan THEN
      RETURN NEW;
    END IF;
  END IF;

  -- No saved plan, no new-loan list, or no explicit month means "not entered".
  IF v_plan IS NULL OR jsonb_typeof(v_plan) IS DISTINCT FROM 'object'
     OR NOT (v_plan ? 'newLoans')
     OR jsonb_typeof(v_plan -> 'newLoans') = 'null' THEN
    RETURN NEW;
  END IF;
  v_loans := v_plan -> 'newLoans';
  IF jsonb_typeof(v_loans) <> 'array' THEN
    RETURN NEW;
  END IF;

  FOR v_loan, v_index IN
    SELECT loan.value, loan.ordinality
    FROM jsonb_array_elements(v_loans) WITH ORDINALITY AS loan(value, ordinality)
  LOOP
    IF jsonb_typeof(v_loan) = 'object' AND v_loan ? 'drawMonth' THEN
      v_month := v_loan -> 'drawMonth';
      IF jsonb_typeof(v_month) = 'null' THEN
        CONTINUE;
      ELSIF jsonb_typeof(v_month) <> 'number' THEN
        RAISE EXCEPTION 'stage6_draw_month_invalid: newLoans[%].drawMonth must be an integer from 1 to 12 or null', v_index
          USING ERRCODE = '22023';
      END IF;

      v_month_number := (v_month #>> '{}')::numeric;
      IF v_month_number < 1 OR v_month_number > 12 OR v_month_number <> trunc(v_month_number) THEN
        RAISE EXCEPTION 'stage6_draw_month_invalid: newLoans[%].drawMonth must be an integer from 1 to 12 or null', v_index
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;
ALTER FUNCTION public.guard_stage6_new_loan_draw_month() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_stage6_new_loan_draw_month() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_stage6_new_loan_draw_month_guard ON public.strategy_data;
CREATE TRIGGER trg_stage6_new_loan_draw_month_guard
BEFORE INSERT OR UPDATE OF csv_finance_data ON public.strategy_data
FOR EACH ROW EXECUTE FUNCTION public.guard_stage6_new_loan_draw_month();

DO $postcheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'public.strategy_data'::regclass
      AND t.tgname = 'trg_stage6_new_loan_draw_month_guard'
      AND t.tgenabled <> 'D' AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'STAGE6 drawMonth trigger was not installed';
  END IF;
END;
$postcheck$;

COMMIT;
