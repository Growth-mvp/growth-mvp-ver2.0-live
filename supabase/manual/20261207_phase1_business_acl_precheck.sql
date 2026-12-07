-- PHASE1 business ACL migration precheck. Read-only metadata and authorization inventory.
-- Does not select row data, company IDs, credentials, or business JSON.
-- Run each block separately in Supabase SQL Editor; retain outputs for comparison.

BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database_name, current_user AS executing_role,
       current_setting('transaction_read_only') AS transaction_read_only,
       t.relname AS table_name, pg_get_userbyid(t.relowner) AS owner,
       t.relrowsecurity AS rls_enabled, t.relforcerowsecurity AS force_rls
FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
WHERE n.nspname='public' AND t.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY t.relname;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name, c.relname AS table_name, p.privilege,
       has_table_privilege(r.rolname,c.oid,p.privilege) AS effective_table_privilege
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
WHERE r.rolname IN ('anon','authenticated','service_role')
  AND n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY r.rolname,c.relname,p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,
       CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE g.rolname END AS grantee,
       x.privilege_type,x.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) x
LEFT JOIN pg_roles g ON g.oid=x.grantee
WHERE n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
  AND (x.grantee=0 OR g.rolname IN ('anon','authenticated','service_role'))
ORDER BY c.relname,grantee,x.privilege_type;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name, c.relname AS table_name, a.attname AS column_name, p.privilege,
       has_column_privilege(r.rolname,c.oid,a.attname,p.privilege) AS effective_column_privilege
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege)
WHERE r.rolname IN ('anon','authenticated','service_role')
  AND n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY r.rolname,c.relname,a.attname,p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,a.attname AS column_name,
       CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE g.rolname END AS grantee,
       x.privilege_type,x.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) x
LEFT JOIN pg_roles g ON g.oid=x.grantee
WHERE n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
  AND (x.grantee=0 OR g.rolname IN ('anon','authenticated','service_role'))
ORDER BY c.relname,a.attname,grantee,x.privilege_type;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname='public' AND tablename IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY tablename,policyname;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT n.nspname AS schema_name, c.relname AS table_name, t.tgname AS trigger_name,
       pg_get_triggerdef(t.oid,true) AS trigger_definition, t.tgenabled AS enabled_state,
       p.proname AS function_name, pg_get_userbyid(p.proowner) AS function_owner,
       p.prosecdef AS security_definer, p.proconfig AS function_settings
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_proc p ON p.oid=t.tgfoid
WHERE NOT t.tgisinternal AND n.nspname='public'
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY c.relname,t.tgname;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT p.oid::regprocedure AS function_signature, n.nspname AS schema_name,
       pg_get_userbyid(p.proowner) AS function_owner, p.prosecdef AS security_definer,
       p.proconfig AS function_settings,
       has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role_execute,
       p.proacl AS explicit_acl
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE (n.nspname='public' AND p.proname IN ('save_strategy_data_snapshot','save_strategy_departments_snapshot'))
   OR (n.nspname='rls_private' AND p.proname IN ('strategy_role','progress_log_scope_allowed','member_strategy_patch_allowed'))
ORDER BY n.nspname,p.proname,p.oid::regprocedure::text;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name, t.tgname AS revision_trigger_name,
       t.tgenabled AS enabled_state, pg_get_triggerdef(t.oid,true) AS trigger_definition
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname='strategy_data' AND NOT t.tgisinternal
  AND t.tgname='trg_strategy_data_bump_revision';
ROLLBACK;

-- Before apply, compare results with expected source branch and deployment approval.
-- Missing tables/roles, unexpected ownership/RLS/trigger state or unexplained ACL drift is STOP.
