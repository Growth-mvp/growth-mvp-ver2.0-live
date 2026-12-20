-- READ ONLY. Post-check for 20261224000100_company_knowledge_employee_sharing.sql.
-- Counts and policy metadata only; no company identifiers or knowledge content is returned.
SELECT 'evaluation_target_gate_removed'::text AS check_name,
  CASE WHEN NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.company_knowledge_items'::regclass
      AND conname = 'company_knowledge_evaluation_target_check'
  ) THEN 1 ELSE 0 END::bigint AS value
UNION ALL
SELECT 'survey_constraints_present', count(*)::bigint FROM pg_constraint
WHERE conrelid = 'public.company_knowledge_items'::regclass
  AND conname IN ('company_knowledge_aggregate_only_check', 'company_knowledge_survey_count_check') AND convalidated
UNION ALL
SELECT 'search_function_service_role_only',
  CASE WHEN has_function_privilege('service_role', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)', 'EXECUTE')
  THEN 1 ELSE 0 END::bigint
UNION ALL
SELECT 'search_function_shared_kinds_ignore_targets',
  CASE WHEN pg_get_functiondef('public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure)
    LIKE '%item.kind IN (''official_policy'', ''evaluation_criteria'', ''survey_summary'')%'
  THEN 1 ELSE 0 END::bigint;
