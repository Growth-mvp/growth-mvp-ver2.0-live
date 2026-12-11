-- GROWTH SHIFT STAGE4 release precheck (read-only).
-- Run in Supabase SQL Editor before applying
-- 20261211000100_stage4_use_draft_service_rpc.sql.
-- This script reads catalog metadata and function definitions only; it does not
-- select customer rows or change database state.
BEGIN TRANSACTION READ ONLY;

-- 1) Table owners, RLS flags and grants. The migration requires the plan table
-- owner to be postgres because the draft guard compares current_user to it.
WITH wanted(name) AS (
  VALUES
    ('public.strategy_data'),
    ('public.stage4_plan_documents'),
    ('public.stage4_plan_document_events'),
    ('public.company_members')
)
SELECT
  w.name AS requested_table,
  c.oid::regclass AS resolved_table,
  CASE WHEN c.oid IS NULL THEN NULL ELSE pg_get_userbyid(c.relowner) END AS owner,
  c.relkind,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  c.relacl AS table_acl
FROM wanted w
LEFT JOIN pg_class c ON c.oid = to_regclass(w.name)
ORDER BY w.name;

-- 1a) RLS policies on the Stage 4 tables; policy expressions contain no row data.
SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual AS using_expression,
  with_check AS check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('stage4_plan_documents', 'stage4_plan_document_events')
ORDER BY tablename, policyname;

-- 2) Required RPCs and helper functions: owner, SECURITY DEFINER, search path,
-- full installed definition, and effective role EXECUTE checks.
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

-- 3) ACL entries as stored, including default ACL expansion where proacl is NULL.
WITH wanted(signature) AS (
  VALUES
    ('public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)'),
    ('public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)'),
    ('public.stage4_assign_project_identity(uuid,uuid,integer,integer,text,integer,text)')
), resolved AS (
  SELECT to_regprocedure(signature) AS oid FROM wanted
)
SELECT
  p.oid::regprocedure AS function_name,
  CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE gr.rolname END AS grantee,
  CASE WHEN acl.grantor = 0 THEN 'PUBLIC' ELSE go.rolname END AS grantor,
  acl.privilege_type,
  acl.is_grantable
FROM resolved r
JOIN pg_proc p ON p.oid = r.oid
CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
LEFT JOIN pg_roles gr ON gr.oid = acl.grantee
LEFT JOIN pg_roles go ON go.oid = acl.grantor
ORDER BY 1, 2, 4;

-- 4) All non-internal triggers on the three affected tables, including enabled
-- state, trigger function security properties and the trigger function source.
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

-- 5) Constraints and indexes for Stage 4 storage, including the events FK.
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

-- 6) Catalog-tracked objects that depend on or are referenced by the affected
-- tables. PL/pgSQL text-body table references are not all recorded in pg_depend;
-- use the trigger inventory and installed function definitions above as well.
WITH target_relations AS (
  SELECT oid FROM pg_class WHERE oid IN (
    to_regclass('public.strategy_data'),
    to_regclass('public.stage4_plan_documents'),
    to_regclass('public.stage4_plan_document_events')
  )
)
SELECT
  d.refobjid::regclass AS referenced_relation,
  pg_describe_object(d.classid, d.objid, d.objsubid) AS dependent_object,
  d.deptype AS dependency_type
FROM pg_depend d
JOIN target_relations r ON r.oid = d.refobjid
WHERE d.refclassid = 'pg_class'::regclass
ORDER BY 1, 2;

-- 7) Migration history, if the Supabase migration ledger is present.
SELECT to_regclass('supabase_migrations.schema_migrations') AS migration_ledger;

COMMIT;
