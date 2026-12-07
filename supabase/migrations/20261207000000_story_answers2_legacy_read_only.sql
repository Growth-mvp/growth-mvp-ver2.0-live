-- strategy_data.answers2 is now the revision-checked source of truth.
-- Keep story_answers2 readable only for rows whose main answers2 column is NULL/absent,
-- but prevent current and already-open old clients from independently changing this legacy copy.
-- This migration changes ACLs only; it does not read or rewrite customer rows, RLS policies, or triggers.
BEGIN;

DO $guard$
DECLARE
  v_table regclass := to_regclass('public.story_answers2');
  v_privilege text;
  v_column record;
BEGIN
  IF v_table IS NULL THEN
    RAISE EXCEPTION 'Required table public.story_answers2 is missing';
  END IF;

  -- Keep service_role's pre-existing effective table rights unchanged.
  IF to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Required role service_role is missing';
  END IF;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF has_table_privilege('service_role', v_table, v_privilege) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'service_role must retain % on story_answers2', v_privilege;
    END IF;
  END LOOP;

  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM PUBLIC, anon;
  REVOKE INSERT, UPDATE, DELETE ON TABLE public.story_answers2 FROM authenticated;

  -- Column-level grants can survive REVOKE of table-level privileges.
  FOR v_column IN
    SELECT a.attname
    FROM pg_attribute a
    WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    EXECUTE format('REVOKE INSERT (%I), UPDATE (%I) ON TABLE public.story_answers2 FROM PUBLIC, anon, authenticated', v_column.attname, v_column.attname);
  END LOOP;

  GRANT SELECT ON TABLE public.story_answers2 TO authenticated;

  IF NOT has_table_privilege('authenticated', v_table, 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must retain legacy read access';
  END IF;
  FOREACH v_privilege IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF has_table_privilege('anon', v_table, v_privilege) OR has_table_privilege('authenticated', v_table, v_privilege) THEN
      RAISE EXCEPTION 'unexpected % privilege remains for anon/authenticated on story_answers2', v_privilege;
    END IF;
  END LOOP;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF NOT has_table_privilege('service_role', v_table, v_privilege) THEN
      RAISE EXCEPTION 'service_role lost % on story_answers2', v_privilege;
    END IF;
  END LOOP;
END;
$guard$;

COMMIT;
