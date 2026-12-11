-- GROWTH SHIFT STAGE4 staging inventory (read-only; catalog metadata only).
-- Does not read application rows or mutate the database.
BEGIN TRANSACTION READ ONLY;

-- 1) Public relations: exact staging inventory, including owner and RLS state.
SELECT
  n.nspname AS schema_name,
  c.relname AS relation_name,
  c.relkind AS relation_kind,
  pg_get_userbyid(c.relowner) AS owner,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  c.relacl AS relation_acl
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
ORDER BY c.relkind, c.relname;

-- 2) Columns for the minimum Stage 4 dependencies. No row values are selected.
WITH wanted(table_name) AS (
  VALUES
    ('companies'),
    ('company_members'),
    ('strategy_data'),
    ('stage4_plan_documents'),
    ('stage4_plan_document_events')
)
SELECT
  w.table_name AS requested_table,
  c.oid::regclass AS resolved_table,
  a.attnum AS ordinal_position,
  a.attname AS column_name,
  format_type(a.atttypid, a.atttypmod) AS data_type,
  a.attnotnull AS not_null,
  pg_get_expr(d.adbin, d.adrelid) AS default_expression,
  col_description(a.attrelid, a.attnum) AS column_comment
FROM wanted w
LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || w.table_name)
LEFT JOIN pg_attribute a ON a.attrelid = c.oid
  AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
ORDER BY w.table_name, a.attnum;

-- 3) Constraints and indexes on Stage 4 tables and their referenced tables.
SELECT
  c.conrelid::regclass AS table_name,
  c.conname AS constraint_name,
  c.contype AS constraint_type,
  c.confrelid::regclass AS referenced_table,
  pg_get_constraintdef(c.oid, true) AS definition
FROM pg_constraint c
WHERE c.conrelid IN (
    to_regclass('public.stage4_plan_documents'),
    to_regclass('public.stage4_plan_document_events')
  )
   OR c.confrelid IN (
    to_regclass('public.stage4_plan_documents'),
    to_regclass('public.stage4_plan_document_events')
  )
ORDER BY 1, 2;

SELECT
  i.indrelid::regclass AS table_name,
  i.indexrelid::regclass AS index_name,
  pg_get_indexdef(i.indexrelid) AS definition
FROM pg_index i
WHERE i.indrelid IN (
  to_regclass('public.stage4_plan_documents'),
  to_regclass('public.stage4_plan_document_events')
)
ORDER BY 1, 2;

-- 4) Stage 4 policies. Policy text contains no row data.
SELECT
  schemaname, tablename, policyname, permissive, roles, cmd,
  qual AS using_expression, with_check AS check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('stage4_plan_documents', 'stage4_plan_document_events')
ORDER BY tablename, policyname;

-- 5) Stage 4 RPC and helper function definitions, owners, settings and ACL.
WITH wanted(signature) AS (
  VALUES
    ('public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)'),
    ('public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)'),
    ('public.stage4_assign_project_identity(uuid,uuid,integer,integer,text,integer,text)'),
    ('public.stage4_plan_documents_owner()'),
    ('public.stage4_plan_documents_guard()'),
    ('public.stage4_plan_documents_draft_guard()'),
    ('public.stage4_plan_documents_audit()'),
    ('public.stage4_guard_project_lifecycle()'),
    ('public.stage4_guard_plan_adoption_lifecycle()')
)
SELECT
  w.signature AS requested_function,
  p.oid::regprocedure AS resolved_function,
  CASE WHEN p.oid IS NULL THEN NULL ELSE pg_get_userbyid(p.proowner) END AS owner,
  p.prosecdef AS security_definer,
  p.proconfig AS function_settings,
  CASE WHEN p.oid IS NULL THEN NULL ELSE has_function_privilege('anon', p.oid, 'EXECUTE') END AS anon_execute,
  CASE WHEN p.oid IS NULL THEN NULL ELSE has_function_privilege('authenticated', p.oid, 'EXECUTE') END AS authenticated_execute,
  CASE WHEN p.oid IS NULL THEN NULL ELSE has_function_privilege('service_role', p.oid, 'EXECUTE') END AS service_role_execute,
  CASE WHEN p.oid IS NULL THEN NULL ELSE p.proacl END AS explicit_acl,
  CASE WHEN p.oid IS NULL THEN NULL ELSE pg_get_functiondef(p.oid) END AS installed_definition
FROM wanted w
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(w.signature)
ORDER BY w.signature;

-- 6) Enabled state and definitions of triggers on all relevant tables.
SELECT
  c.oid::regclass AS table_name,
  t.tgname AS trigger_name,
  t.tgenabled AS enabled_state, -- O=origin, D=disabled, R=replica, A=always
  pg_get_triggerdef(t.oid, true) AS trigger_definition,
  p.oid::regprocedure AS trigger_function,
  pg_get_userbyid(p.proowner) AS function_owner,
  p.prosecdef AS function_security_definer,
  p.proconfig AS function_settings,
  pg_get_functiondef(p.oid) AS trigger_function_definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal
  AND c.oid IN (
    to_regclass('public.strategy_data'),
    to_regclass('public.stage4_plan_documents'),
    to_regclass('public.stage4_plan_document_events')
  )
ORDER BY 1, 2;

-- 7) Catalog-tracked dependencies. PL/pgSQL text-body references may not appear
-- here; compare installed function and trigger definitions above as well.
SELECT
  d.refobjid::regclass AS referenced_relation,
  pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_object,
  d.deptype AS dependency_type
FROM pg_depend d
WHERE d.refclassid = 'pg_class'::regclass
  AND d.refobjid IN (
    to_regclass('public.strategy_data'),
    to_regclass('public.stage4_plan_documents'),
    to_regclass('public.stage4_plan_document_events')
  )
ORDER BY 1, 2;

-- 8) Migration history relation presence only; no ledger rows are read.
SELECT to_regclass('supabase_migrations.schema_migrations') AS migration_ledger;

COMMIT;
