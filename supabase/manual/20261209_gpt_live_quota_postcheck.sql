-- GPT-Live 利用枠の適用後確認。読み取りのみ（DDL・DML なし）。
-- 期待値は各行の comment を参照。件数は適用直後は 0 のはず（利用者の行はまだ無い）。

select 'table_and_rls' as check_name,
       (to_regclass('public.gpt_live_sessions') is not null)::text as table_exists,
       (select relrowsecurity::text from pg_class where oid = 'public.gpt_live_sessions'::regclass) as rls_enabled, -- 期待: true
       (select count(*)::text from pg_policy where polrelid = 'public.gpt_live_sessions'::regclass) as policies;     -- 期待: 0（service_role だけが通る）

select 'functions_present' as check_name, string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ' | ' order by p.proname) as result
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'gpt_live%';

select 'function_security' as check_name, p.proname || ': secdef=' || p.prosecdef::text || ' search_path_fixed=' || (p.proconfig is not null and array_to_string(p.proconfig, ',') like '%search_path%')::text as result
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'gpt_live%' order by p.proname;

select 'function_execute_privileges' as check_name,
       p.proname || ': anon=' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
       || ' authenticated=' || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
       || ' service_role=' || has_function_privilege('service_role', p.oid, 'EXECUTE')::text as result   -- 期待: anon/authenticated=false, service_role=true
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'gpt_live%' order by p.proname;

select 'table_privileges' as check_name,
       'anon_select=' || has_table_privilege('anon', 'public.gpt_live_sessions', 'SELECT')::text
       || ' authenticated_select=' || has_table_privilege('authenticated', 'public.gpt_live_sessions', 'SELECT')::text
       || ' authenticated_insert=' || has_table_privilege('authenticated', 'public.gpt_live_sessions', 'INSERT')::text as result; -- 期待: すべて false

select 'existing_tables_untouched' as check_name,
       (select count(*)::text from public.companies) as companies,
       (select count(*)::text from public.company_members) as company_members,
       (select count(*)::text from public.gpt_live_sessions) as gpt_live_sessions_rows;
