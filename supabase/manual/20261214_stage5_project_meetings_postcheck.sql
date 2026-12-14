-- 事後確認（読み取りのみ）。期待値: table_exists true、rls_enabled true、anon/authenticated の権限なし、service_role は SELECT・INSERT・UPDATE のみ、行数 0 から開始。
select
  to_regclass('public.stage5_project_meetings') is not null as table_exists,
  (select relrowsecurity from pg_class where oid = 'public.stage5_project_meetings'::regclass) as rls_enabled,
  has_table_privilege('anon', 'public.stage5_project_meetings', 'SELECT') as anon_select,
  has_table_privilege('authenticated', 'public.stage5_project_meetings', 'SELECT') as authenticated_select,
  has_table_privilege('service_role', 'public.stage5_project_meetings', 'SELECT') as service_select,
  has_table_privilege('service_role', 'public.stage5_project_meetings', 'INSERT') as service_insert,
  has_table_privilege('service_role', 'public.stage5_project_meetings', 'UPDATE') as service_update,
  has_table_privilege('service_role', 'public.stage5_project_meetings', 'DELETE') as service_delete,
  (select count(*) from public.stage5_project_meetings) as row_count,
  (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'stage5_project_meetings') as index_count;
