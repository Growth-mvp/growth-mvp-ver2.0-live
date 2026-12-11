-- GROWTH SHIFT Stage 4 staging apply precheck (read-only; catalog only).
-- Proceed with 20261211_stage4_staging_apply.sql only if every check is PASS.
BEGIN TRANSACTION READ ONLY;

WITH checks(check_name, passed, observed) AS (
  SELECT 'executor is postgres', current_user = 'postgres', current_user::text
  UNION ALL SELECT 'public.companies exists', to_regclass('public.companies') IS NOT NULL, coalesce(to_regclass('public.companies')::text, 'missing')
  UNION ALL SELECT 'public.company_members exists', to_regclass('public.company_members') IS NOT NULL, coalesce(to_regclass('public.company_members')::text, 'missing')
  UNION ALL SELECT 'public.strategy_data exists', to_regclass('public.strategy_data') IS NOT NULL, coalesce(to_regclass('public.strategy_data')::text, 'missing')
  UNION ALL SELECT 'companies.id is uuid', (SELECT format_type(a.atttypid,a.atttypmod)='uuid' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.companies') AND a.attname='id' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.companies') AND a.attname='id' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'company_members.company_id is uuid', (SELECT format_type(a.atttypid,a.atttypmod)='uuid' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='company_id' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='company_id' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'company_members.user_id is uuid', (SELECT format_type(a.atttypid,a.atttypmod)='uuid' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='user_id' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='user_id' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'company_members.role is text', (SELECT format_type(a.atttypid,a.atttypmod)='text' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='role' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.company_members') AND a.attname='role' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'strategy_data.id is uuid', (SELECT format_type(a.atttypid,a.atttypmod)='uuid' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='id' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='id' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'strategy_data.company_id is uuid', (SELECT format_type(a.atttypid,a.atttypmod)='uuid' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='company_id' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='company_id' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'strategy_data.departments is jsonb', (SELECT format_type(a.atttypid,a.atttypmod)='jsonb' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='departments' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='departments' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'strategy_data.revision is integer', (SELECT format_type(a.atttypid,a.atttypmod)='integer' FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='revision' AND a.attnum>0 AND NOT a.attisdropped), coalesce((SELECT format_type(a.atttypid,a.atttypmod) FROM pg_attribute a WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attname='revision' AND a.attnum>0 AND NOT a.attisdropped), 'missing')
  UNION ALL SELECT 'companies.id is primary key', EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='id' WHERE c.conrelid=to_regclass('public.companies') AND c.contype='p' AND c.conkey=ARRAY[a.attnum]::smallint[]), 'see constraints output below'
  UNION ALL SELECT 'strategy_data.id is primary key', EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='id' WHERE c.conrelid=to_regclass('public.strategy_data') AND c.contype='p' AND c.conkey=ARRAY[a.attnum]::smallint[]), 'see constraints output below'
  UNION ALL SELECT 'auth.uid() exists', to_regprocedure('auth.uid()') IS NOT NULL, coalesce(to_regprocedure('auth.uid()')::text, 'missing')
  UNION ALL SELECT 'auth.uid() returns uuid', (SELECT p.prorettype='uuid'::regtype FROM pg_proc p WHERE p.oid=to_regprocedure('auth.uid()')), coalesce((SELECT format_type(p.prorettype,NULL) FROM pg_proc p WHERE p.oid=to_regprocedure('auth.uid()')), 'missing')
  UNION ALL SELECT 'gen_random_uuid() exists', to_regprocedure('gen_random_uuid()') IS NOT NULL, coalesce(to_regprocedure('gen_random_uuid()')::text, 'missing')
  UNION ALL SELECT 'anon role exists', EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon'), 'anon'
  UNION ALL SELECT 'authenticated role exists', EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated'), 'authenticated'
  UNION ALL SELECT 'service_role exists', EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role'), 'service_role'
  UNION ALL SELECT 'stage4_plan_documents absent', to_regclass('public.stage4_plan_documents') IS NULL, coalesce(to_regclass('public.stage4_plan_documents')::text, 'absent')
  UNION ALL SELECT 'stage4_plan_document_events absent', to_regclass('public.stage4_plan_document_events') IS NULL, coalesce(to_regclass('public.stage4_plan_document_events')::text, 'absent')
  UNION ALL SELECT 'old stage4_use_draft absent', to_regprocedure('public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)') IS NULL, coalesce(to_regprocedure('public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)')::text, 'absent')
  UNION ALL SELECT 'verified stage4 RPC absent', to_regprocedure('public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)') IS NULL, coalesce(to_regprocedure('public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)')::text, 'absent')
  UNION ALL SELECT 'Stage 4 helper functions absent',
    to_regprocedure('public.stage4_plan_documents_owner()') IS NULL
    AND to_regprocedure('public.stage4_plan_documents_guard()') IS NULL
    AND to_regprocedure('public.stage4_plan_documents_draft_guard()') IS NULL
    AND to_regprocedure('public.stage4_plan_documents_audit()') IS NULL,
    'owner/guard/draft_guard/audit'
)
SELECT check_name, CASE WHEN passed THEN 'PASS' ELSE 'STOP' END AS result, observed
FROM checks
ORDER BY check_name;

-- Review current core relation owners, RLS and constraints without reading rows.
SELECT c.oid::regclass AS relation_name,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced
FROM pg_class c
WHERE c.oid IN (to_regclass('public.companies'), to_regclass('public.company_members'), to_regclass('public.strategy_data'))
ORDER BY 1;

SELECT conrelid::regclass AS relation_name, conname, contype, pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE conrelid IN (to_regclass('public.companies'), to_regclass('public.company_members'), to_regclass('public.strategy_data'))
ORDER BY 1, 2;

-- Review the policies needed by the existing membership lookup and strategy API.
-- Do not change these policies as part of the Stage 4 setup.
SELECT schemaname, tablename, policyname, permissive, roles, cmd,
       qual AS using_expression, with_check AS check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('companies', 'company_members', 'strategy_data')
ORDER BY tablename, policyname;

SELECT c.oid::regclass AS relation_name,
       pg_get_userbyid(c.relowner) AS owner,
       c.relacl AS relation_acl
FROM pg_class c
WHERE c.oid IN (to_regclass('public.companies'),
                to_regclass('public.company_members'),
                to_regclass('public.strategy_data'))
ORDER BY 1;

SELECT to_regclass('supabase_migrations.schema_migrations') AS migration_ledger;
COMMIT;
