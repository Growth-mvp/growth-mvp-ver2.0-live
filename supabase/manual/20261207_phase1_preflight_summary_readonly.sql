-- PHASE1 preflight executive summary. Metadata and counts only; no customer rows or JSON.
-- Run each block separately in Supabase SQL Editor and retain the result sets.

BEGIN TRANSACTION READ ONLY;
WITH required(table_name) AS (
  VALUES ('strategy_data'),('okrs'),('stage4_plan_documents'),('story_answers2'),('progress_logs')
), inventory AS (
  SELECT r.table_name,c.oid,c.relowner,c.relrowsecurity
  FROM required r LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||r.table_name)
)
SELECT count(*) FILTER (WHERE oid IS NOT NULL) AS required_tables_found,
       count(*) FILTER (WHERE oid IS NULL) AS required_tables_missing,
       count(*) FILTER (WHERE oid IS NOT NULL AND NOT relrowsecurity) AS required_tables_without_rls,
       count(*) FILTER (WHERE oid IS NOT NULL AND pg_get_userbyid(relowner)<>'postgres') AS tables_not_owned_by_postgres,
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') AS anon_role_present,
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') AS authenticated_role_present,
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') AS service_role_present,
       EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.strategy_data')
               AND t.tgname='trg_strategy_data_bump_revision' AND NOT t.tgisinternal AND t.tgenabled<>'D') AS revision_trigger_enabled,
       EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.strategy_data')
               AND t.tgname='stage5_finance_actual_entries_guard' AND NOT t.tgisinternal AND t.tgenabled<>'D') AS finance_actual_guard_enabled
FROM inventory;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT has_table_privilege('authenticated','public.strategy_data','UPDATE') AS authenticated_strategy_table_update,
       count(*) FILTER (WHERE has_column_privilege('authenticated','public.strategy_data',a.attname,'UPDATE')) AS authenticated_strategy_column_updates,
       has_table_privilege('authenticated','public.okrs','TRUNCATE') AS authenticated_okrs_truncate,
       has_table_privilege('authenticated','public.okrs','TRIGGER') AS authenticated_okrs_trigger,
       has_table_privilege('authenticated','public.okrs','REFERENCES') AS authenticated_okrs_references,
       (SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) x
        WHERE c.oid=to_regclass('public.okrs') AND c.relacl IS NOT NULL
          AND x.grantee=0 AND x.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')) AS public_okrs_write_acl_rows,
       (SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) x
        JOIN pg_roles r ON r.oid=x.grantee
        WHERE c.oid=to_regclass('public.okrs') AND c.relacl IS NOT NULL AND r.rolname='anon'
          AND x.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')) AS anon_okrs_write_acl_rows,
       has_table_privilege('authenticated','public.okrs','SELECT') AS authenticated_okrs_select
FROM pg_attribute a
WHERE a.attrelid=to_regclass('public.strategy_data') AND a.attnum>0 AND NOT a.attisdropped;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,
       count(*) FILTER (WHERE NOT t.tgisinternal AND t.tgenabled<>'D') AS enabled_user_trigger_count,
       COALESCE(jsonb_agg(jsonb_build_object('name',t.tgname,'enabled',t.tgenabled::text,
          'function',p.oid::regprocedure::text) ORDER BY t.tgname)
          FILTER (WHERE NOT t.tgisinternal),'[]'::jsonb) AS trigger_inventory
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
LEFT JOIN pg_trigger t ON t.tgrelid=c.oid
LEFT JOIN pg_proc p ON p.oid=t.tgfoid
WHERE n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','story_answers2','progress_logs')
GROUP BY c.relname ORDER BY c.relname;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT count(*) AS active_application_transactions,
       count(*) FILTER (WHERE state='active') AS currently_running_application_statements,
       max(clock_timestamp()-xact_start) AS oldest_application_transaction_age
FROM pg_stat_activity
WHERE datname=current_database() AND pid<>pg_backend_pid()
  AND usename IN ('authenticator','authenticated','service_role')
  AND xact_start IS NOT NULL AND state<>'idle';
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
DO $cron_summary$
DECLARE v_total integer:=0; v_active integer:=0;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE 'SELECT count(*),count(*) FILTER (WHERE active) FROM cron.job' INTO v_total,v_active;
    RAISE NOTICE 'pg_cron jobs: total %, active %; review schedule and pause any job that writes during the maintenance window',v_total,v_active;
  ELSE
    RAISE NOTICE 'pg_cron.job not present';
  END IF;
END;
$cron_summary$;
ROLLBACK;

-- Read the detailed files only after this summary:
-- 20261207_phase1_business_acl_precheck.sql
-- 20261207_story_answers2_acl_precheck.sql
-- 20261207_okrs_acl_emergency_precheck.sql
-- 20261206_pt409_precheck.sql and 20261206_stage5_finance_guard_precheck.sql
-- Expected before migration: company/table inventory matches, RLS/guard state is understood,
-- application transaction count is 0 after the Data API is disabled and active writes drain.
-- Preserve all detailed rollback GRANT outputs before applying any independent ACL runbook.
