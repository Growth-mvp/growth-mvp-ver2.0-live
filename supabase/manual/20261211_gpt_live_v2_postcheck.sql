-- GPT-Live 予約v2（20261210）と精算区別（20261211）の本番適用後確認。読み取りのみ（DDL・DML なし）。
-- 実行は backup-prod.ps1 -Mode Query（default_transaction_read_only=on を強制）で行う。

select 'gpt_live_functions_after' as check_name, string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ' | ' order by p.proname) as result
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname like 'gpt_live%';

select 'reserve_11_args_present' as check_name,
       exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'gpt_live_reserve' and p.pronargs = 11)::text as result;

select 'reserve_10_args_absent' as check_name,
       (not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'gpt_live_reserve' and p.pronargs = 10))::text as result;

select 'settle_provisional_present' as check_name,
       exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'gpt_live_settle_provisional')::text as result;

select 'new_columns_present' as check_name,
       (select count(*)::text from information_schema.columns
         where table_schema = 'public' and table_name = 'gpt_live_sessions'
           and column_name in ('last_heartbeat_at', 'close_refused_count', 'close_refused_first_at', 'settlement_basis')) as result;

select 'execute_privileges' as check_name,
       has_function_privilege('service_role', 'public.gpt_live_reserve(uuid,uuid,uuid,uuid,uuid,integer,integer,integer,integer,integer,boolean)', 'EXECUTE')::text
       || '/' || has_function_privilege('anon', 'public.gpt_live_reserve(uuid,uuid,uuid,uuid,uuid,integer,integer,integer,integer,integer,boolean)', 'EXECUTE')::text
       || '/' || has_function_privilege('authenticated', 'public.gpt_live_reserve(uuid,uuid,uuid,uuid,uuid,integer,integer,integer,integer,integer,boolean)', 'EXECUTE')::text
       || '/' || has_function_privilege('service_role', 'public.gpt_live_settle_provisional(uuid,uuid,integer)', 'EXECUTE')::text
       || '/' || has_function_privilege('anon', 'public.gpt_live_settle_provisional(uuid,uuid,integer)', 'EXECUTE')::text
       || '/' || has_function_privilege('authenticated', 'public.gpt_live_settle_provisional(uuid,uuid,integer)', 'EXECUTE')::text as result;

select 'gpt_live_row_counts_after' as check_name,
       settlement || '=' || count(*)::text as result
  from public.gpt_live_sessions
 group by settlement
 order by settlement;

select 'settlement_basis_counts' as check_name,
       coalesce(settlement_basis, 'null') || '=' || count(*)::text as result
  from public.gpt_live_sessions
 group by settlement_basis
 order by 1;
