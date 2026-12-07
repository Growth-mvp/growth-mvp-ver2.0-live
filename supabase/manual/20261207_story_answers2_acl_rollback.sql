-- PHASE1-B/C: rollback for 20261207000000_story_answers2_legacy_read_only.sql.
-- Never run automatically. Capture exact table/column grants with precheck and obtain separate approval.
BEGIN;
DO $rollback$
DECLARE
  v_separate_approval boolean := false; -- set true only after separate rollback approval
  v_precheck_capture_confirmed boolean := false; -- set true after comparing saved precheck output
  v_restore_grants_sql text := 'PASTE_PRECHECK_RESTORE_GRANTS_HERE';
  v_statement text;
  v_column record;
  v_privilege text;
  v_role text;
BEGIN
  IF NOT v_separate_approval OR NOT v_precheck_capture_confirmed THEN
    RAISE EXCEPTION 'Stop: separate approval and confirmed precheck capture are required';
  END IF;
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Stop: rollback requires postgres owner role';
  END IF;
  IF to_regclass('public.story_answers2') IS NULL OR to_regclass('public.strategy_data') IS NULL THEN
    RAISE EXCEPTION 'Stop: required tables are missing';
  END IF;
  IF v_restore_grants_sql = 'PASTE_PRECHECK_RESTORE_GRANTS_HERE' THEN
    RAISE EXCEPTION 'Stop: paste restore_grants_sql captured by precheck';
  END IF;

  -- Remove the migration guard and return to the saved pre-migration ACL state.
  DROP TRIGGER IF EXISTS trg_guard_ambiguous_story_answers2_empty ON public.strategy_data;
  DROP FUNCTION IF EXISTS public.guard_ambiguous_story_answers2_empty();
  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM PUBLIC, anon, authenticated;

  FOR v_column IN
    SELECT a.attname FROM pg_attribute a
    WHERE a.attrelid = 'public.story_answers2'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    FOREACH v_role IN ARRAY ARRAY['PUBLIC', 'anon', 'authenticated'] LOOP
      FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
        EXECUTE format('REVOKE %s (%I) ON TABLE public.story_answers2 FROM %s',
                       v_privilege, v_column.attname, v_role);
      END LOOP;
    END LOOP;
  END LOOP;

  FOREACH v_statement IN ARRAY regexp_split_to_array(v_restore_grants_sql, ';') LOOP
    v_statement := btrim(v_statement, E' \t\n\r');
    IF v_statement = '' THEN CONTINUE; END IF;
    IF v_statement !~* '^GRANT (SELECT|INSERT|UPDATE|DELETE|TRUNCATE|TRIGGER|REFERENCES) ON TABLE public[.]story_answers2 TO (PUBLIC|anon|authenticated)$'
       AND v_statement !~* '^GRANT (SELECT|INSERT|UPDATE|DELETE|TRUNCATE|TRIGGER|REFERENCES) ON TABLE public[.]story_answers2 TO (PUBLIC|anon|authenticated) WITH GRANT OPTION$'
       AND v_statement !~* $column_grant$^GRANT (SELECT|INSERT|UPDATE|REFERENCES) \(("([^\"]|"")*"|[a-z_][a-z_0-9$]*)\) ON TABLE public[.]story_answers2 TO (PUBLIC|anon|authenticated)( WITH GRANT OPTION)?$$column_grant$ THEN
      RAISE EXCEPTION 'Stop: statement is not a precheck-generated GRANT for story_answers2: %', v_statement;
    END IF;
    EXECUTE v_statement;
  END LOOP;
END;
$rollback$;
COMMIT;

-- After rollback compare table/column ACLs and effective rights with the saved precheck.
-- This rollback intentionally re-enables the previous direct legacy writes.
