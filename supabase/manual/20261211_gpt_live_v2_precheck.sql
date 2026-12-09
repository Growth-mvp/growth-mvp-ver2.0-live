-- GPT-Live 予約v2（20261210）と精算区別（20261211）の本番適用前確認。読み取りのみ（DDL・DML なし）。
-- 実行は backup-prod.ps1 -Mode Query（default_transaction_read_only=on を強制）で行う。
-- 行の中身（企業・利用者の情報）は出力しない。件数と定義だけを見る。

select 'server_version' as check_name, version() as result;

select 'gpt_live_functions_before' as check_name, string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ' | ' order by p.proname) as result
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'gpt_live%';

select 'gpt_live_sessions_columns_before' as check_name, string_agg(column_name, ',' order by ordinal_position) as result
  from information_schema.columns
 where table_schema = 'public' and table_name = 'gpt_live_sessions';

select 'migration_20261209_recorded' as check_name,
       exists (select 1 from supabase_migrations.schema_migrations where version = '20261209000000')::text as result;

select 'rls_private_schema' as check_name,
       exists (select 1 from pg_namespace where nspname = 'rls_private')::text as result;

select 'gpt_live_row_counts' as check_name,
       settlement || '=' || count(*)::text as result
  from public.gpt_live_sessions
 group by settlement
 order by settlement;

select 'pg_cron_job' as check_name,
       coalesce(string_agg(jobname || ' ' || schedule || ' active=' || active::text, ', '), 'none') as result
  from cron.job;
