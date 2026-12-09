-- GPT-Live 利用枠（20261209_gpt_live_quota.sql）の本番適用前確認。読み取りのみ（DDL・DML なし）。
-- 実行は backup-prod.ps1 -Mode Query（default_transaction_read_only=on を強制）で行う。
-- 行の中身（会社名・利用者の情報）は出力しない。件数と定義のみを見る。

select 'server_version' as check_name, version() as result;

select 'gpt_live_objects_before_apply' as check_name,
       (to_regclass('public.gpt_live_sessions') is not null)::text as table_exists,
       (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'gpt_live%') as functions_existing;

select 'required_tables' as check_name,
       (to_regclass('public.companies') is not null)::text as companies,
       (to_regclass('public.company_members') is not null)::text as company_members,
       (to_regclass('public.strategy_data') is not null)::text as strategy_data;

select 'id_column_types' as check_name, table_name || '.' || column_name || '=' || data_type as result
  from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'companies' and column_name = 'id')
     or (table_name = 'company_members' and column_name in ('company_id', 'user_id')))
 order by table_name, column_name;

select 'rls_enabled' as check_name, c.relname || '=' || c.relrowsecurity::text as result
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname in ('companies', 'company_members', 'strategy_data')
 order by c.relname;

select 'schema_privileges' as check_name,
       has_schema_privilege('anon', 'public', 'CREATE')::text as anon_create_on_public,
       has_schema_privilege('authenticated', 'public', 'CREATE')::text as authenticated_create_on_public;

select 'migration_history' as check_name, count(*)::text || ' rows, latest=' || max(version) as result
  from supabase_migrations.schema_migrations;

select 'migration_20261209_recorded' as check_name,
       exists (select 1 from supabase_migrations.schema_migrations where version = '20261209000000')::text as result;

select 'row_counts' as check_name,
       (select count(*)::text from public.companies) as companies,
       (select count(*)::text from public.company_members) as company_members;

select 'orphan_company_members' as check_name,
       (select count(*)::text from public.company_members m
         where not exists (select 1 from public.companies c where c.id = m.company_id)) as result;
