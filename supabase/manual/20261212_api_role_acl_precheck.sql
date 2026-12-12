-- Read-only inventory before migration 20261212000100.
-- No row data, secret values, JWTs, or connection details are returned.
WITH
roles AS (
  SELECT to_regrole('anon') AS anon_oid, to_regrole('authenticated') AS auth_oid,
         to_regrole('service_role') AS service_oid
),
relation_inventory AS (
  SELECT c.oid, c.relname, c.relkind,
    string_agg(p.privilege, ', ' ORDER BY p.privilege)
      FILTER (WHERE has_table_privilege('anon', c.oid, p.privilege)) AS anon_effective,
    string_agg(p.privilege, ', ' ORDER BY p.privilege)
      FILTER (WHERE has_table_privilege('authenticated', c.oid, p.privilege)) AS authenticated_effective,
    string_agg(p.privilege, ', ' ORDER BY p.privilege)
      FILTER (WHERE has_table_privilege('service_role', c.oid, p.privilege)) AS service_role_effective
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                     ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(privilege)
  WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.oid, c.relname, c.relkind
),
column_inventory AS (
  SELECT c.relname, a.attname,
    string_agg(p.privilege, ', ' ORDER BY p.privilege)
      FILTER (WHERE has_column_privilege('anon', c.oid, a.attname, p.privilege)) AS anon_effective
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
  WHERE n.nspname = 'public' AND c.relname LIKE 'org_alignment\_%' ESCAPE '\'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.relname, a.attname
),
sequence_inventory AS (
  SELECT c.oid, c.relname,
    string_agg(p.privilege, ', ' ORDER BY p.privilege)
      FILTER (WHERE has_sequence_privilege('anon', c.oid, p.privilege)) AS anon_effective
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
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
default_inventory AS (
  SELECT pg_get_userbyid(d.defaclrole) AS creator,
         coalesce(n.nspname, '<global>') AS schema_name,
         CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions'
              WHEN 'T' THEN 'types' WHEN 'n' THEN 'schemas' ELSE d.defaclobjtype::text END AS object_type,
         CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
         string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type) AS privileges,
         bool_or(a.is_grantable) AS grantable
  FROM pg_default_acl d
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  GROUP BY d.defaclrole, n.nspname, d.defaclobjtype, a.grantee
),
trigger_inventory AS (
  SELECT p.oid,
    format('%I.%I(%s)', pn.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS signature,
    p.pronargs AS argument_count,
    p.prorettype::regtype::text AS return_type,
    pg_get_userbyid(p.proowner) AS function_owner,
    count(DISTINCT t.oid) FILTER (WHERE tn.nspname = 'public') AS public_table_trigger_count,
    string_agg(DISTINCT format('%I.%I', tn.nspname, c.relname), ', ' ORDER BY format('%I.%I', tn.nspname, c.relname))
      FILTER (WHERE tn.nspname = 'public') AS tables,
    p.prosecdef AS security_definer,
    coalesce(array_to_string(p.proconfig, ', '), '') AS function_settings,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute,
    EXISTS (
      SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
    ) AS public_execute
  FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
  LEFT JOIN pg_trigger t ON t.tgfoid = p.oid AND NOT t.tgisinternal
  LEFT JOIN pg_class c ON c.oid = t.tgrelid
  LEFT JOIN pg_namespace tn ON tn.oid = c.relnamespace AND tn.nspname = 'public'
  WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype
  GROUP BY p.oid, pn.nspname, p.proname, p.pronargs, p.prosecdef, p.proconfig
),
trigger_attachment_inventory AS (
  SELECT
    (SELECT count(DISTINCT p.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
        AND p.prorettype = 'trigger'::regtype) AS public_connected_function_count,
    (SELECT count(DISTINCT p.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
        AND p.prorettype = 'trigger'::regtype AND t.tgenabled <> 'D') AS public_enabled_function_count,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
        AND p.proname = 'touch_updated_at' AND p.prorettype = 'trigger'::regtype) AS touch_updated_at_connections,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
        AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
        AND p.prorettype = 'trigger'::regtype) AS private_progress_guard_connections,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
        AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
        AND p.prorettype = 'trigger'::regtype AND t.tgenabled <> 'D') AS private_progress_guard_enabled
),
rls_private_inventory AS (
  SELECT p.oid,
    format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS signature,
    p.prosecdef AS security_definer,
    coalesce(array_to_string(p.proconfig, ', '), '') AS function_settings,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'rls_private'
),
report AS (
  SELECT 'org_alignment_relation'::text AS section, relname AS object_name,
         format('kind=%s; anon=%s; authenticated=%s; service_role=%s', relkind,
           coalesce(anon_effective, 'none'), coalesce(authenticated_effective, 'none'), coalesce(service_role_effective, 'none')) AS observed,
         'anon effective privileges none; authenticated/service_role preserved'::text AS expected
  FROM relation_inventory
  UNION ALL
  SELECT 'org_alignment_column', relname || '.' || attname,
         format('anon=%s', coalesce(anon_effective, 'none')),
         'anon effective column privileges none'
  FROM column_inventory WHERE anon_effective IS NOT NULL
  UNION ALL
  SELECT 'org_alignment_sequence', relname,
         format('anon=%s', coalesce(anon_effective, 'none')),
         'anon effective sequence privileges none'
  FROM sequence_inventory
  UNION ALL
  SELECT 'default_acl', creator || ' / ' || schema_name || ' / ' || object_type || ' / ' || grantee,
         format('privileges=%s; grantable=%s', privileges, grantable::text),
         CASE
           WHEN schema_name = 'public' AND creator = 'postgres' AND grantee = 'anon'
             THEN 'migration removes postgres-owned public anon defaults'
           WHEN schema_name = 'public' AND creator = 'supabase_admin' AND grantee = 'anon'
             THEN 'residual: not changed; postgres is not a member of supabase_admin'
           ELSE 'inventory only'
         END
  FROM default_inventory
  UNION ALL
  SELECT 'trigger_function', signature,
         format('arguments=%s; return=%s; owner=%s; public_trigger_count=%s; tables=%s; security_definer=%s; settings=%s; anon/authenticated/service_role/PUBLIC=%s/%s/%s/%s',
           argument_count, return_type, function_owner, public_table_trigger_count, coalesce(tables, 'none'), security_definer::text, coalesce(function_settings, ''), anon_execute::text,
           authenticated_execute::text, service_role_execute::text, public_execute::text),
         'target public trigger-returning routine; verify grants and attachment separately'::text
  FROM trigger_inventory
  UNION ALL
  SELECT 'trigger_attachment_state', 'public and rls_private measured routines',
         format('public_connected_functions=%s/19; public_enabled_functions=%s/19; touch_updated_at_connections=%s; rls_private.progress_logs_guard_identity_connections=%s; enabled=%s',
           public_connected_function_count, public_enabled_function_count, touch_updated_at_connections,
           private_progress_guard_connections, private_progress_guard_enabled),
         'expected before migration: 19/19 connected+enabled public functions; touch_updated_at unconnected; rls_private guard attached and enabled once'
  FROM trigger_attachment_inventory
  UNION ALL
  SELECT 'rls_private_function', signature,
         format('security_definer=%s; settings=%s; anon/authenticated/service_role=%s/%s/%s',
           security_definer::text, coalesce(function_settings, ''), anon_execute::text,
           authenticated_execute::text, service_role_execute::text),
         'no anon access; inspect authenticated helper scope and keep required RLS EXECUTE grants'::text
  FROM rls_private_inventory
  UNION ALL
  SELECT 'rls_private_schema', 'PostgREST / schema usage',
         format('pgrst.db_schemas=%s; anon_usage=%s; authenticated_usage=%s; service_role_usage=%s; PUBLIC_create=%s',
           coalesce(current_setting('pgrst.db_schemas', true), '<not exposed by this SQL session>'),
           has_schema_privilege('anon', 'rls_private', 'USAGE')::text,
           has_schema_privilege('authenticated', 'rls_private', 'USAGE')::text,
           has_schema_privilege('service_role', 'rls_private', 'USAGE')::text,
           (NOT EXISTS (
             SELECT 1 FROM aclexplode(coalesce(ns.nspacl, acldefault('n', ns.nspowner))) a
             WHERE a.grantee = 0 AND a.privilege_type = 'CREATE'
           ))::text),
         'rls_private is not in PostgREST exposed schemas; no anon USAGE; authenticated RLS usage retained'::text
  FROM pg_namespace ns WHERE ns.nspname = 'rls_private'
)
SELECT section, object_name, observed, expected
FROM report
ORDER BY section, object_name;
