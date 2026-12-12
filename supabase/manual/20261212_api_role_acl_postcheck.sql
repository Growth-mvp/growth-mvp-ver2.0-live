-- Read-only postcheck for migration 20261212000100.
-- Returns one result set; no row data or secret values are returned.
WITH
org_relations AS (
  SELECT c.oid, c.relname, c.relkind,
    bool_or(has_table_privilege('anon', c.oid, p.privilege)) AS anon_has_privilege
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                     ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(privilege)
  WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.oid, c.relname, c.relkind
),
org_columns AS (
  SELECT c.oid, c.relname, a.attname,
    bool_or(has_column_privilege('anon', c.oid, a.attname, p.privilege)) AS anon_has_privilege
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
  WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.oid, c.relname, a.attname
),
org_sequences AS (
  SELECT c.oid, c.relname,
    bool_or(has_sequence_privilege('anon', c.oid, p.privilege)) AS anon_has_privilege
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) p(privilege)
  WHERE n.nspname = 'public' AND c.relkind = 'S'
    AND (c.relname LIKE 'org_alignment\_%' ESCAPE '\' OR EXISTS (
      SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = t.relnamespace
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
        AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        AND tn.nspname = 'public' AND t.relname LIKE 'org_alignment\_%' ESCAPE '\'
    ))
  GROUP BY c.oid, c.relname
),
trigger_functions AS (
  SELECT DISTINCT p.oid, format('%I.%I(%s)', pn.nspname, p.proname,
    pg_get_function_identity_arguments(p.oid)) AS signature,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
    EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec,
    bool_and(t.tgenabled <> 'D') AS trigger_enabled
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace
  JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public'
    AND pn.nspname IN ('public', 'rls_private') AND p.prorettype = 'trigger'::regtype
  GROUP BY p.oid, pn.nspname, p.proname
),
default_acl_inventory AS (
  SELECT d.defaclrole, d.defaclobjtype,
    coalesce(n.nspname, '<global>') AS schema_name,
    pg_get_userbyid(d.defaclrole) AS creator,
    CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions' ELSE d.defaclobjtype::text END AS object_type,
    CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
    string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type) AS privileges
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE d.defaclnamespace = 0 OR n.nspname = 'public'
  GROUP BY d.defaclrole, d.defaclobjtype, d.defaclnamespace, n.nspname, a.grantee
),
report AS (
  SELECT 'org_alignment_relations'::text AS check_name,
    CASE WHEN count(*) > 0 AND count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END AS result,
    format('relations=%s; anon_privileged=%s', count(*), count(*) FILTER (WHERE anon_has_privilege)) AS detail
  FROM org_relations
  UNION ALL
  SELECT 'org_alignment_columns',
    CASE WHEN count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END,
    format('anon_privileged_columns=%s', count(*) FILTER (WHERE anon_has_privilege))
  FROM org_columns
  UNION ALL
  SELECT 'org_alignment_sequences',
    CASE WHEN count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END,
    format('sequences=%s; anon_privileged=%s', count(*), count(*) FILTER (WHERE anon_has_privilege))
  FROM org_sequences
  UNION ALL
  SELECT 'trigger_function_execute',
    CASE WHEN count(*) > 0 AND count(*) FILTER (WHERE anon_exec OR auth_exec OR service_exec OR public_exec) = 0
      THEN 'PASS' ELSE 'FAIL' END,
    format('trigger_functions=%s; functions_with_api_or_public_execute=%s; disabled_triggers=%s',
      count(*), count(*) FILTER (WHERE anon_exec OR auth_exec OR service_exec OR public_exec),
      count(*) FILTER (WHERE NOT trigger_enabled))
  FROM trigger_functions
  UNION ALL
  SELECT 'public_default_anon',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
    coalesce(string_agg(creator || ' / ' || object_type || ' / ' || privileges, '; '), 'no public anon defaults')
  FROM default_acl_inventory WHERE schema_name = 'public' AND grantee = 'anon'
  UNION ALL
  SELECT 'future_function_default_PUBLIC',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
    coalesce(string_agg(creator || ' / ' || schema_name || ' / ' || privileges, '; '), 'no global or public PUBLIC function defaults for migration owners')
  FROM default_acl_inventory WHERE creator IN ('postgres', 'supabase_admin')
    AND (schema_name IN ('<global>', 'public')) AND object_type = 'functions' AND grantee = 'PUBLIC'
  UNION ALL
  SELECT 'rls_private_access', 'INFO',
    format('schema_exists=%s; anon_usage=%s; authenticated_usage=%s; service_role_usage=%s; pgrst.db_schemas=%s',
      (to_regnamespace('rls_private') IS NOT NULL)::text,
      coalesce(has_schema_privilege('anon', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(has_schema_privilege('authenticated', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(has_schema_privilege('service_role', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(current_setting('pgrst.db_schemas', true), '<not exposed by SQL session; use existing PGRST106 check>'))
)
SELECT check_name, result, detail FROM report ORDER BY check_name;
