-- READ ONLY. Run after applying 20261221000100. Returns counts and catalog state only.
WITH checks AS (
  SELECT 'approved_items'::text AS check_name, count(*)::bigint AS value FROM public.company_knowledge_items WHERE approval_status='approved'
  UNION ALL SELECT 'draft_items', count(*) FROM public.company_knowledge_items WHERE approval_status='draft'
  UNION ALL SELECT 'survey_metrics_null_with_complete_legacy_aggregate', count(*) FROM public.company_knowledge_items
    WHERE kind IN ('survey_summary','organization_assessment_summary') AND survey_metrics IS NULL
      AND survey_name IS NOT NULL AND survey_period_from IS NOT NULL AND survey_questions IS NOT NULL
      AND target_population IS NOT NULL AND population_count IS NOT NULL AND response_count IS NOT NULL
      AND response_count <= population_count AND usage_scope IS NOT NULL
  UNION ALL SELECT 'survey_constraint_violations', count(*) FROM public.company_knowledge_items
    WHERE kind IN ('survey_summary','organization_assessment_summary') AND NOT (
      (survey_metrics IS NULL AND survey_name IS NOT NULL AND survey_period_from IS NOT NULL AND survey_questions IS NOT NULL
        AND target_population IS NOT NULL AND population_count IS NOT NULL AND response_count IS NOT NULL
        AND response_count <= population_count AND usage_scope IS NOT NULL)
      OR (survey_metrics IS NOT NULL AND jsonb_typeof(survey_metrics->'metrics')='object'
        AND jsonb_typeof(survey_metrics->'metrics'->'numericQuestions')='array'
        AND jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions')='array'
        AND (CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'numericQuestions')='array' THEN jsonb_array_length(survey_metrics->'metrics'->'numericQuestions') ELSE 0 END > 0
          OR CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions')='array' THEN jsonb_array_length(survey_metrics->'metrics'->'freeTextQuestions') ELSE 0 END > 0)))
  UNION ALL SELECT 'evaluation_scope_violations', count(*) FROM public.company_knowledge_items
    WHERE kind='evaluation_criteria' AND cardinality(target_job_titles)=0 AND cardinality(target_grades)=0 AND audience_roles<>ARRAY['admin']::text[]
  UNION ALL SELECT 'chunks_total', count(*) FROM public.company_knowledge_item_chunks
  UNION ALL SELECT 'chunks_reviewed_pending_legacy_compatible', count(*) FROM public.company_knowledge_item_chunks WHERE reviewed AND auto_safety_status='pending'
  UNION ALL SELECT 'chunks_held', count(*) FROM public.company_knowledge_item_chunks WHERE auto_safety_status='held'
  UNION ALL SELECT 'chunks_safe', count(*) FROM public.company_knowledge_item_chunks WHERE auto_safety_status='safe'
  UNION ALL SELECT 'required_constraints_present', count(*) FROM pg_constraint WHERE conrelid='public.company_knowledge_items'::regclass
    AND conname IN ('company_knowledge_evaluation_target_check','company_knowledge_aggregate_only_check') AND convalidated
  UNION ALL SELECT 'search_function_rejects_held', CASE WHEN pg_get_functiondef('public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure) LIKE '%auto_safety_status <> ''held''%' THEN 1 ELSE 0 END
)
SELECT check_name, value FROM checks ORDER BY check_name;
