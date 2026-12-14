-- 事前確認（読み取りのみ）。すべて期待どおりであることを確認してから適用する。
select
  to_regclass('public.stage5_project_meetings') is null as table_absent,
  to_regclass('public.companies') is not null as companies_exists,
  to_regclass('public.strategy_data') is not null as strategy_data_exists,
  to_regclass('auth.users') is not null as auth_users_exists,
  (select data_type from information_schema.columns
    where table_schema = 'public' and table_name = 'strategy_data' and column_name = 'id') as strategy_data_id_type,
  (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) as api_roles_count;
