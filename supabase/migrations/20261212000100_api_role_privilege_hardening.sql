-- Tighten anonymous privileges on organization-alignment objects, prevent the
-- postgres migration owner from reintroducing anonymous defaults, and remove
-- direct EXECUTE grants from trigger-only functions.
--
-- This migration does not change RLS policies, authenticated/service_role
-- grants on organization-alignment relations, or any row data.
BEGIN;

DO $precheck$
DECLARE
  v_public_schema oid := to_regnamespace('public');
  v_anon oid := to_regrole('anon');
  v_owner text;
  v_current_is_superuser boolean;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Migration requires the postgres role';
  END IF;
  IF v_public_schema IS NULL OR v_anon IS NULL
     OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Required schema or API role is missing; stop before ACL changes';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  ) THEN
    RAISE EXCEPTION 'No public org_alignment relations found; verify target environment';
  END IF;
  SELECT rolsuper INTO v_current_is_superuser FROM pg_roles WHERE rolname = current_user;

  -- A schema-local REVOKE cannot undo a global default GRANT. Do not broaden
  -- the migration across every schema if one is found; require a separate review.
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclnamespace = 0 AND a.grantee = v_anon
  ) THEN
    RAISE EXCEPTION 'Global anon default ACL exists; scope and review it before applying';
  END IF;

  -- Only alter default ACLs for roles which create objects in public and the
  -- postgres migration owner. Other schemas and object owners are not guessed.
  FOR v_owner IN
    SELECT DISTINCT r.rolname
    FROM pg_default_acl d
    JOIN pg_roles r ON r.oid = d.defaclrole
    WHERE d.defaclnamespace = v_public_schema
    UNION SELECT 'postgres'
  LOOP
    IF v_owner <> current_user AND NOT coalesce(v_current_is_superuser, false)
       AND NOT pg_has_role(current_user, v_owner, 'MEMBER') THEN
      RAISE EXCEPTION 'Cannot safely change default ACLs owned by role %', v_owner;
    END IF;
  END LOOP;
END
$precheck$;

-- Preserve authenticated and service_role effective rights on org_alignment
-- relations while removing anonymous ACLs below. This is an assertion snapshot,
-- not a data copy.
CREATE TEMP TABLE _org_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, role_name, privilege,
       has_table_privilege(role_name, c.oid, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) privs(privilege)
WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f');

CREATE TEMP TABLE _org_column_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, a.attnum, a.attname, role_name, privilege,
       has_column_privilege(role_name, c.oid, a.attname, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) privs(privilege)
WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f');

CREATE TEMP TABLE _org_sequence_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, role_name, privilege,
       has_sequence_privilege(role_name, c.oid, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) privs(privilege)
WHERE n.nspname = 'public' AND c.relkind = 'S'
  AND (c.relname LIKE 'org_alignment\_%' ESCAPE '\' OR EXISTS (
    SELECT 1 FROM pg_depend d
    JOIN pg_class owning_table ON owning_table.oid = d.refobjid
    JOIN pg_namespace owning_schema ON owning_schema.oid = owning_table.relnamespace
    WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
      AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
      AND owning_schema.nspname = 'public'
      AND owning_table.relname LIKE 'org_alignment\_%' ESCAPE '\'
  ));

DO $revoke_org_alignment$
DECLARE
  v_relation record;
  v_column record;
  v_sequence record;
BEGIN
  FOR v_relation IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS qualified_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM anon', v_relation.qualified_name);
    FOR v_column IN
      SELECT a.attname, x.privilege_type
      FROM pg_attribute a
      CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid = v_relation.oid AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attacl IS NOT NULL AND x.grantee = to_regrole('anon')::oid
    LOOP
      EXECUTE format('REVOKE %s (%I) ON TABLE %s FROM anon',
        v_column.privilege_type, v_column.attname, v_relation.qualified_name);
    END LOOP;
  END LOOP;

  FOR v_sequence IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS qualified_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND (c.relname LIKE 'org_alignment\_%' ESCAPE '\' OR EXISTS (
        SELECT 1 FROM pg_depend d
        JOIN pg_class owning_table ON owning_table.oid = d.refobjid
        JOIN pg_namespace owning_schema ON owning_schema.oid = owning_table.relnamespace
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
          AND owning_schema.nspname = 'public'
          AND owning_table.relname LIKE 'org_alignment\_%' ESCAPE '\'
      ))
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM anon', v_sequence.qualified_name);
  END LOOP;
END
$revoke_org_alignment$;

-- Trigger functions cannot be called as ordinary RPCs. Their EXECUTE ACL is not
-- needed when a table trigger fires; PostgreSQL invokes them through the trigger.
DO $revoke_trigger_functions$
DECLARE
  v_function record;
BEGIN
  FOR v_function IN
    SELECT DISTINCT p.oid::regprocedure AS signature
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace table_schema ON table_schema.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace function_schema ON function_schema.oid = p.pronamespace
    WHERE NOT t.tgisinternal AND table_schema.nspname = 'public'
      AND function_schema.nspname IN ('public', 'rls_private')
      AND p.prorettype = 'trigger'::regtype
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role',
      v_function.signature);
  END LOOP;
END
$revoke_trigger_functions$;

-- Remove custom anon defaults for public objects created by each measured owner.
-- PostgreSQL's built-in PUBLIC function default is also revoked globally for
-- these owners so future public RPCs require an explicit GRANT. Existing RPC ACLs
-- are unchanged; migrations already grant authenticated/service_role explicitly.
DO $revoke_defaults$
DECLARE
  v_owner text;
  v_current_is_superuser boolean;
BEGIN
  SELECT rolsuper INTO v_current_is_superuser FROM pg_roles WHERE rolname = current_user;
  FOR v_owner IN
    SELECT DISTINCT r.rolname
    FROM pg_default_acl d
    JOIN pg_roles r ON r.oid = d.defaclrole
    WHERE d.defaclnamespace = to_regnamespace('public')
    UNION SELECT 'postgres'
  LOOP
    IF v_owner <> current_user AND NOT coalesce(v_current_is_superuser, false)
       AND NOT pg_has_role(current_user, v_owner, 'MEMBER') THEN
      RAISE EXCEPTION 'Cannot safely change default ACLs owned by role %', v_owner;
    END IF;
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon', v_owner);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon', v_owner);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon', v_owner);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC', v_owner);
  END LOOP;
END
$revoke_defaults$;

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1 FROM _org_acl_before b
    WHERE b.had_privilege AND NOT has_table_privilege(b.role_name, b.relation_oid, b.privilege)
  ) OR EXISTS (
    SELECT 1 FROM _org_column_acl_before b
    WHERE b.had_privilege AND NOT has_column_privilege(b.role_name, b.relation_oid, b.attname, b.privilege)
  ) OR EXISTS (
    SELECT 1 FROM _org_sequence_acl_before b
    WHERE b.had_privilege AND NOT has_sequence_privilege(b.role_name, b.relation_oid, b.privilege)
  ) THEN
    RAISE EXCEPTION 'Authenticated or service_role effective rights changed; transaction rolled back';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(privilege)
    WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND has_table_privilege('anon', c.oid, p.privilege)
  ) OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
    WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND has_column_privilege('anon', c.oid, a.attname, p.privilege)
  ) THEN
    RAISE EXCEPTION 'anon retains effective privileges on an org_alignment relation; inspect PUBLIC ACLs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND (c.relname LIKE 'org_alignment\_%' ESCAPE '\' OR EXISTS (
        SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
        JOIN pg_namespace tn ON tn.oid = t.relnamespace
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
          AND tn.nspname = 'public' AND t.relname LIKE 'org_alignment\_%' ESCAPE '\'
      )) AND (has_sequence_privilege('anon', c.oid, 'USAGE')
          OR has_sequence_privilege('anon', c.oid, 'SELECT')
          OR has_sequence_privilege('anon', c.oid, 'UPDATE'))
  ) THEN
    RAISE EXCEPTION 'anon retains effective privileges on an org_alignment sequence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace tn ON tn.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace pn ON pn.oid = p.pronamespace
    WHERE NOT t.tgisinternal AND tn.nspname = 'public'
      AND pn.nspname IN ('public', 'rls_private')
      AND p.prorettype = 'trigger'::regtype
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'An API role retains EXECUTE on a public-table trigger function';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclnamespace = to_regnamespace('public')
      AND a.grantee = to_regrole('anon')::oid
  ) THEN
    RAISE EXCEPTION 'anon default privileges remain for objects created in public';
  END IF;
END
$postcheck$;

COMMIT;
