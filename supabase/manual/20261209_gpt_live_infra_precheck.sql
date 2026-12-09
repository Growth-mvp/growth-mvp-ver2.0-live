-- 孤立セッション回収に使う既存インフラの確認（読み取りのみ）。
select 'extensions_installed' as check_name, string_agg(extname, ',' order by extname) as result
  from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault', 'pgcrypto');
select 'extensions_available' as check_name, string_agg(name || ':' || coalesce(default_version,'-'), ',' order by name) as result
  from pg_available_extensions where name in ('pg_cron', 'pg_net', 'supabase_vault');
select 'cron_schema_present' as check_name, (to_regnamespace('cron') is not null)::text as result;
select 'vault_schema_present' as check_name, (to_regnamespace('vault') is not null)::text as result;
