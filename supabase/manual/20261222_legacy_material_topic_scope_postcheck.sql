-- READ ONLY. Post-apply checks for 20261222000100 (legacy 'material' topic scope). Counts and catalog state only.
WITH fn AS (
  SELECT pg_get_functiondef('public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure) AS def
),
checks AS (
  SELECT 'migration_20261221000100_registered' AS check_name, (SELECT count(*)::bigint FROM supabase_migrations.schema_migrations WHERE version = '20261221000100') AS value
  UNION ALL SELECT 'migration_20261222000100_registered', (SELECT count(*)::bigint FROM supabase_migrations.schema_migrations WHERE version = '20261222000100' AND name = 'company_knowledge_legacy_material_topic_scope')
  UNION ALL SELECT 'search_fn_material_partition_fix', CASE WHEN (SELECT def FROM fn) LIKE '%PARTITION BY CASE%' AND (SELECT def FROM fn) LIKE '%item.topic_key = ''material'' THEN%' THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_fn_rejects_held', CASE WHEN (SELECT def FROM fn) LIKE '%auto_safety_status <> ''held''%' THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_fn_safe_or_reviewed_rule', CASE WHEN (SELECT def FROM fn) LIKE '%(chunk.reviewed OR chunk.auto_safety_status = ''safe'')%' THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_fn_anon_execute', CASE WHEN has_function_privilege('anon', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure, 'EXECUTE') THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_fn_authenticated_execute', CASE WHEN has_function_privilege('authenticated', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure, 'EXECUTE') THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_fn_service_role_execute', CASE WHEN has_function_privilege('service_role', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure, 'EXECUTE') THEN 1 ELSE 0 END
  UNION ALL SELECT 'rls_items_enabled', (SELECT count(*)::bigint FROM pg_class WHERE oid = 'public.company_knowledge_items'::regclass AND relrowsecurity)
  UNION ALL SELECT 'rls_chunks_enabled', (SELECT count(*)::bigint FROM pg_class WHERE oid = 'public.company_knowledge_item_chunks'::regclass AND relrowsecurity)
  UNION ALL SELECT 'admin_rpc_approve_authenticated_execute', CASE WHEN has_function_privilege('authenticated', 'public.approve_company_knowledge_item(uuid,uuid,uuid,integer)'::regprocedure, 'EXECUTE') THEN 1 ELSE 0 END
  UNION ALL SELECT 'admin_rpc_save_authenticated_execute', CASE WHEN has_function_privilege('authenticated', 'public.save_company_knowledge_draft_with_chunks(uuid,uuid,uuid,integer,jsonb,jsonb,boolean)'::regprocedure, 'EXECUTE') THEN 1 ELSE 0 END
  UNION ALL SELECT 'items_total', (SELECT count(*)::bigint FROM public.company_knowledge_items)
  UNION ALL SELECT 'items_approved', (SELECT count(*)::bigint FROM public.company_knowledge_items WHERE approval_status = 'approved')
  UNION ALL SELECT 'items_draft', (SELECT count(*)::bigint FROM public.company_knowledge_items WHERE approval_status = 'draft')
  UNION ALL SELECT 'items_topic_material_total', (SELECT count(*)::bigint FROM public.company_knowledge_items WHERE topic_key = 'material')
  UNION ALL SELECT 'chunks_total', (SELECT count(*)::bigint FROM public.company_knowledge_item_chunks)
  UNION ALL SELECT 'chunks_reviewed', (SELECT count(*)::bigint FROM public.company_knowledge_item_chunks WHERE reviewed)
  UNION ALL SELECT 'chunks_held', (SELECT count(*)::bigint FROM public.company_knowledge_item_chunks WHERE auto_safety_status = 'held')
  UNION ALL SELECT 'chunks_safe', (SELECT count(*)::bigint FROM public.company_knowledge_item_chunks WHERE auto_safety_status = 'safe')
)
SELECT check_name, value FROM checks ORDER BY check_name;
