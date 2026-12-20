-- READ ONLY. Run after applying 20261226000100. Returns counts and catalog state only.
WITH sig AS (
  SELECT 'public.save_company_knowledge_draft_with_coverage(uuid,uuid,uuid,integer,jsonb,jsonb,boolean,text,text[],uuid)'::regprocedure AS fn
)
SELECT 'migration_20261226000100_registered' AS check_name,
  (SELECT count(*)::bigint FROM supabase_migrations.schema_migrations WHERE version = '20261226000100' AND name = 'company_knowledge_atomic_save') AS value
UNION ALL SELECT 'atomic_rpc_service_role_execute', CASE WHEN has_function_privilege('service_role', (SELECT fn FROM sig), 'EXECUTE') THEN 1 ELSE 0 END
UNION ALL SELECT 'atomic_rpc_anon_execute', CASE WHEN has_function_privilege('anon', (SELECT fn FROM sig), 'EXECUTE') THEN 1 ELSE 0 END
UNION ALL SELECT 'atomic_rpc_authenticated_execute', CASE WHEN has_function_privilege('authenticated', (SELECT fn FROM sig), 'EXECUTE') THEN 1 ELSE 0 END
UNION ALL SELECT 'save_request_table_rls_enabled', (SELECT count(*)::bigint FROM pg_class WHERE oid = 'public.company_knowledge_save_requests'::regclass AND relrowsecurity)
UNION ALL SELECT 'save_request_table_api_select', CASE WHEN has_table_privilege('authenticated', 'public.company_knowledge_save_requests', 'SELECT') THEN 1 ELSE 0 END
UNION ALL SELECT 'legacy_save_rpc_still_present', (SELECT count(*)::bigint FROM pg_proc WHERE proname = 'save_company_knowledge_draft_with_chunks')
UNION ALL SELECT 'legacy_coverage_rpc_still_present', (SELECT count(*)::bigint FROM pg_proc WHERE proname = 'set_company_knowledge_parse_coverage')
UNION ALL SELECT 'save_request_rows', (SELECT count(*)::bigint FROM public.company_knowledge_save_requests)
UNION ALL SELECT 'items_total', (SELECT count(*)::bigint FROM public.company_knowledge_items)
UNION ALL SELECT 'items_approved', (SELECT count(*)::bigint FROM public.company_knowledge_items WHERE approval_status = 'approved')
UNION ALL SELECT 'items_draft', (SELECT count(*)::bigint FROM public.company_knowledge_items WHERE approval_status = 'draft')
ORDER BY 1;
