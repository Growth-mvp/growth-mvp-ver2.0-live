-- strategy_data.answers2 is now the revision-checked source of truth.
-- Keep story_answers2 readable only for rows whose main answers2 column is NULL/absent,
-- but prevent current and already-open old clients from independently changing this legacy copy.
-- This migration changes ACLs and adds a guard trigger on strategy_data.answers2.
-- It does not read or rewrite answer bodies or change existing RLS policies/triggers.
BEGIN;

DO $guard$
DECLARE
  v_table regclass := to_regclass('public.story_answers2');
  v_privilege text;
  v_column record;
  v_service_role_oid oid;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Migration requires the postgres owner role';
  END IF;
  IF v_table IS NULL THEN
    RAISE EXCEPTION 'Required table public.story_answers2 is missing';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = v_table) <> 'postgres' THEN
    RAISE EXCEPTION 'story_answers2 owner differs from the expected postgres role';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_table) THEN
    RAISE EXCEPTION 'story_answers2 RLS must be enabled';
  END IF;
  IF to_regclass('public.strategy_data') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'strategy_data' AND column_name = 'answers2'
     ) THEN
    RAISE EXCEPTION 'Required strategy_data.answers2 source of truth is missing';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.strategy_data'::regclass) <> 'postgres' THEN
    RAISE EXCEPTION 'strategy_data owner differs from the expected postgres role';
  END IF;

  -- Keep service_role's pre-existing effective table rights unchanged.
  IF to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Required role service_role is missing';
  END IF;
  v_service_role_oid := to_regrole('service_role')::oid;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF has_table_privilege('service_role', v_table, v_privilege) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'service_role must retain % on story_answers2', v_privilege;
    END IF;
  END LOOP;

  -- PUBLIC/anon ACL removal must not take a service_role right away by inheritance.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) source_acl
    WHERE c.oid = v_table AND c.relacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(c.relacl) service_acl
        WHERE service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC/anon table ACL removal could reduce service_role rights';
  END IF;

  -- Check column rights separately; table-level REVOKE does not remove column ACLs.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) source_acl
    WHERE c.oid = v_table AND a.attacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_column_privilege('service_role', c.oid, a.attname, source_acl.privilege_type)
      AND NOT has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM pg_attribute service_column
        CROSS JOIN LATERAL aclexplode(service_column.attacl) service_acl
        WHERE service_column.attrelid = c.oid AND service_column.attnum = a.attnum
          AND service_column.attacl IS NOT NULL
          AND service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC/anon column ACL removal could reduce service_role rights';
  END IF;

  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM PUBLIC, anon;
  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM authenticated;

  -- Column-level grants can survive REVOKE of table-level privileges. Clear all direct
  -- PUBLIC/anon/authenticated column ACLs and restore authenticated SELECT below.
  FOR v_column IN
    SELECT a.attname, acl.privilege_type,
           CASE acl.grantee
             WHEN 0 THEN 'PUBLIC'
             WHEN to_regrole('anon')::oid THEN 'anon'
             ELSE 'authenticated'
           END AS grantee_name
    FROM pg_attribute a
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attacl IS NOT NULL
      AND acl.grantee IN (0, to_regrole('anon')::oid, to_regrole('authenticated')::oid)
  LOOP
    EXECUTE format('REVOKE %s (%I) ON TABLE public.story_answers2 FROM %s',
                   v_column.privilege_type, v_column.attname, v_column.grantee_name);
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
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) acl
    WHERE c.oid = v_table AND c.relacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION 'unexpected PUBLIC table ACL remains on story_answers2';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE c.oid = v_table AND a.attacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION 'unexpected PUBLIC column ACL remains on story_answers2';
  END IF;
  FOR v_column IN
    SELECT a.attname
    FROM pg_attribute a
    WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_column_privilege('anon', v_table, v_column.attname, v_privilege) THEN
        RAISE EXCEPTION 'anon retains % on story_answers2 column %', v_privilege, v_column.attname;
      END IF;
      IF v_privilege <> 'SELECT' AND has_column_privilege('authenticated', v_table, v_column.attname, v_privilege) THEN
        RAISE EXCEPTION 'authenticated retains % on story_answers2 column %', v_privilege, v_column.attname;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF NOT has_table_privilege('service_role', v_table, v_privilege) THEN
      RAISE EXCEPTION 'service_role lost % on story_answers2', v_privilege;
    END IF;
  END LOOP;
END;
$guard$;

-- If an empty authoritative array coexists with nonempty legacy answers, the old
-- data cannot reveal whether the empty array was intentional. Preserve both copies
-- and reject edits to that field until an explicit migration decision resolves it.
CREATE OR REPLACE FUNCTION public.guard_ambiguous_story_answers2_empty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
BEGIN
  IF OLD.answers2 = '[]'::jsonb
     AND NEW.answers2 IS DISTINCT FROM OLD.answers2
     AND EXISTS (
       SELECT 1
       FROM public.story_answers2 legacy
       WHERE legacy.company_id = OLD.company_id
         AND CASE
           WHEN jsonb_typeof(legacy.answers2) = 'array' THEN jsonb_array_length(legacy.answers2) > 0
           ELSE false
         END
     ) THEN
    RAISE EXCEPTION 'answers2 requires explicit legacy migration review'
      USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_ambiguous_story_answers2_empty() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_ambiguous_story_answers2_empty() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_ambiguous_story_answers2_empty ON public.strategy_data;
CREATE TRIGGER trg_guard_ambiguous_story_answers2_empty
BEFORE UPDATE OF answers2 ON public.strategy_data
FOR EACH ROW EXECUTE FUNCTION public.guard_ambiguous_story_answers2_empty();

COMMIT;
