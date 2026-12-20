-- READ ONLY. Run after applying 20261221000100. Returns counts and catalog state only.
-- Violation predicates mirror the migration CHECK (a CHECK fails only when its predicate is FALSE; NULL passes).
WITH checks AS (
  SELECT 'approved_items'::text AS check_name, count(*)::bigint AS value FROM public.company_knowledge_items WHERE approval_status='approved'
  UNION ALL SELECT 'draft_items', count(*) FROM public.company_knowledge_items WHERE approval_status='draft'
  UNION ALL SELECT 'survey_metrics_null_with_complete_legacy_aggregate', count(*) FROM public.company_knowledge_items
    WHERE kind IN ('survey_summary','organization_assessment_summary') AND survey_metrics IS NULL
      AND survey_name IS NOT NULL AND char_length(survey_name) BETWEEN 1 AND 200
      AND survey_period_from IS NOT NULL AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
      AND target_population IS NOT NULL AND char_length(target_population) BETWEEN 1 AND 300
      AND population_count IS NOT NULL AND population_count >= 0
      AND response_count IS NOT NULL AND response_count >= 0 AND response_count <= population_count
      AND usage_scope IS NOT NULL AND char_length(usage_scope) BETWEEN 1 AND 500
  UNION ALL SELECT 'survey_constraint_violations', count(*) FROM public.company_knowledge_items
    WHERE kind IN ('survey_summary','organization_assessment_summary') AND NOT COALESCE(
      (survey_metrics IS NULL AND survey_name IS NOT NULL AND char_length(survey_name) BETWEEN 1 AND 200
        AND survey_period_from IS NOT NULL AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
        AND target_population IS NOT NULL AND char_length(target_population) BETWEEN 1 AND 300
        AND population_count IS NOT NULL AND population_count >= 0
        AND response_count IS NOT NULL AND response_count >= 0 AND response_count <= population_count
        AND usage_scope IS NOT NULL AND char_length(usage_scope) BETWEEN 1 AND 500)
      OR (survey_metrics IS NOT NULL AND jsonb_typeof(survey_metrics->'metrics') = 'object'
        AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array', false)
        AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array', false)
        AND (CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'numericQuestions') ELSE 0 END > 0
          OR CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'freeTextQuestions') ELSE 0 END > 0))
    , false)
  UNION ALL SELECT 'survey_count_violations', count(*) FROM public.company_knowledge_items
    WHERE ((population_count IS NULL OR population_count >= 0)
      AND (response_count IS NULL OR response_count >= 0)
      AND (population_count IS NULL OR response_count IS NULL OR response_count <= population_count)) IS FALSE
  UNION ALL SELECT 'evaluation_scope_violations', count(*) FROM public.company_knowledge_items
    WHERE (kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0 OR audience_roles = ARRAY['admin']::text[]) IS FALSE
  UNION ALL SELECT 'approved_version_period_overlap_pairs', count(*)
    FROM public.company_knowledge_items a
    JOIN public.company_knowledge_items b
      ON a.company_id = b.company_id AND a.topic_key = b.topic_key AND a.id < b.id
    WHERE a.approval_status = 'approved' AND b.approval_status = 'approved'
      AND COALESCE(a.effective_until, 'infinity'::date) >= COALESCE(b.effective_from, '-infinity'::date)
      AND COALESCE(b.effective_until, 'infinity'::date) >= COALESCE(a.effective_from, '-infinity'::date)
  UNION ALL SELECT 'chunks_total', count(*) FROM public.company_knowledge_item_chunks
  UNION ALL SELECT 'chunks_reviewed_pending_legacy_compatible', count(*) FROM public.company_knowledge_item_chunks WHERE reviewed AND auto_safety_status='pending'
  UNION ALL SELECT 'chunks_held', count(*) FROM public.company_knowledge_item_chunks WHERE auto_safety_status='held'
  UNION ALL SELECT 'chunks_safe', count(*) FROM public.company_knowledge_item_chunks WHERE auto_safety_status='safe'
  UNION ALL SELECT 'required_constraints_present', count(*) FROM pg_constraint WHERE conrelid='public.company_knowledge_items'::regclass
    AND conname IN ('company_knowledge_evaluation_target_check','company_knowledge_aggregate_only_check','company_knowledge_survey_count_check') AND convalidated
  UNION ALL SELECT 'search_function_rejects_held', CASE WHEN pg_get_functiondef('public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure) LIKE '%auto_safety_status <> ''held''%' THEN 1 ELSE 0 END
  UNION ALL SELECT 'search_function_safe_or_reviewed_rule', CASE WHEN pg_get_functiondef('public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)'::regprocedure) LIKE '%(chunk.reviewed OR chunk.auto_safety_status = ''safe'')%' THEN 1 ELSE 0 END
)
SELECT check_name, value FROM checks ORDER BY check_name;
