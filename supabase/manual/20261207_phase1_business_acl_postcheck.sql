-- PHASE1 business ACL postcheck. Read-only metadata and effective privileges only.
-- Run each block separately and compare with the saved precheck.

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,c.relname AS table_name,p.privilege,
       has_table_privilege(r.rolname,c.oid,p.privilege) AS effective_table_privilege
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
WHERE r.rolname IN ('anon','authenticated','service_role') AND n.nspname='public'
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY r.rolname,c.relname,p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,c.relname AS table_name,a.attname AS column_name,p.privilege,
       has_column_privilege(r.rolname,c.oid,a.attname,p.privilege) AS effective_column_privilege
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege)
WHERE r.rolname IN ('anon','authenticated','service_role') AND n.nspname='public'
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
ORDER BY r.rolname,c.relname,a.attname,p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled,
       COALESCE(jsonb_agg(jsonb_build_object('name',p.policyname,'permissive',p.permissive,'roles',p.roles,
         'command',p.cmd,'using',p.qual,'with_check',p.with_check) ORDER BY p.policyname)
         FILTER (WHERE p.policyname IS NOT NULL),'[]'::jsonb) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
LEFT JOIN pg_policies p ON p.schemaname=n.nspname AND p.tablename=c.relname
WHERE n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
GROUP BY c.relname,c.relrowsecurity ORDER BY c.relname;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT p.oid::regprocedure AS function_signature,
       EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x
               WHERE x.grantee=0 AND x.privilege_type='EXECUTE') AS public_execute,
       has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role_execute,
       p.prosecdef AS security_definer,p.proconfig AS function_settings
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN ('save_strategy_data_snapshot','save_strategy_departments_snapshot')
ORDER BY p.oid::regprocedure::text;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT count(*) FILTER (WHERE has_table_privilege('authenticated','public.strategy_data','UPDATE')) AS authenticated_strategy_table_update,
       count(*) FILTER (WHERE has_column_privilege('authenticated','public.strategy_data',a.attname,'UPDATE')) AS authenticated_strategy_column_updates,
       count(*) FILTER (WHERE has_table_privilege('anon','public.strategy_data','SELECT')
                        OR has_table_privilege('anon','public.strategy_data','UPDATE')) AS anon_strategy_table_rights,
       count(*) FILTER (WHERE has_table_privilege('authenticated','public.story_answers2','INSERT')
                        OR has_table_privilege('authenticated','public.story_answers2','UPDATE')
                        OR has_table_privilege('authenticated','public.story_answers2','DELETE')) AS authenticated_legacy_write_rights
FROM pg_attribute a WHERE a.attrelid='public.strategy_data'::regclass AND a.attnum>0 AND NOT a.attisdropped;
ROLLBACK;

-- Expected: authenticated direct strategy_data UPDATE and all its column UPDATEs are 0;
-- story_answers2 authenticated effective right is SELECT only; anon has no business table rights;
-- authenticated can EXECUTE both snapshot RPCs, while PUBLIC/anon cannot.
-- Compare service_role effective table/column rights and existing finance/revision triggers
-- against precheck; unexplained differences are a stop condition.
