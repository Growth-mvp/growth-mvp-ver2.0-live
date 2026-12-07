-- PHASE1 forward recovery for an accidental loss of the authenticated save-RPC grants.
-- This is NOT a rollback and deliberately never restores direct table UPDATE privileges.
-- Run only after matching application code and both migrations are present.
BEGIN;
DO $recovery$
DECLARE
  v_full regprocedure := to_regprocedure('public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb)');
  v_partial regprocedure := to_regprocedure('public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb)');
  v_column record;
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'Stop: recovery requires postgres owner role'; END IF;
  IF v_full IS NULL OR v_partial IS NULL THEN RAISE EXCEPTION 'Stop: required snapshot RPC is missing'; END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid=v_full) IS DISTINCT FROM true
     OR (SELECT prosecdef FROM pg_proc WHERE oid=v_partial) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Stop: snapshot RPC SECURITY DEFINER contract differs';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=v_full AND 'search_path=pg_catalog, public, auth, rls_private'=ANY(p.proconfig))
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=v_partial AND 'search_path=pg_catalog, public, auth, rls_private'=ANY(p.proconfig)) THEN
    RAISE EXCEPTION 'Stop: snapshot RPC search_path contract differs';
  END IF;

  REVOKE ALL ON FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) FROM PUBLIC, anon;
  REVOKE ALL ON FUNCTION public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb) TO authenticated;

  IF has_table_privilege('authenticated','public.strategy_data','UPDATE')
     OR has_table_privilege('authenticated','public.story_answers2','INSERT')
     OR has_table_privilege('authenticated','public.story_answers2','UPDATE')
     OR has_table_privilege('authenticated','public.story_answers2','DELETE') THEN
    RAISE EXCEPTION 'Stop: direct-write ACL is unsafe; this recovery will not alter it';
  END IF;
  FOR v_column IN SELECT a.attname FROM pg_attribute a
    WHERE a.attrelid='public.strategy_data'::regclass AND a.attnum>0 AND NOT a.attisdropped
  LOOP
    IF has_column_privilege('authenticated','public.strategy_data',v_column.attname,'UPDATE') THEN
      RAISE EXCEPTION 'Stop: authenticated retains direct UPDATE on strategy_data column %',v_column.attname;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated',v_full,'EXECUTE')
     OR NOT has_function_privilege('authenticated',v_partial,'EXECUTE')
     OR has_function_privilege('anon',v_full,'EXECUTE')
     OR has_function_privilege('anon',v_partial,'EXECUTE') THEN
    RAISE EXCEPTION 'Stop: resulting RPC EXECUTE grants do not match the safe contract';
  END IF;
END;
$recovery$;
COMMIT;

-- Afterwards run 20261207_phase1_business_acl_postcheck.sql and the isolated application
-- smoke tests. If they fail, keep writes paused and forward-fix the app/DB contract.
