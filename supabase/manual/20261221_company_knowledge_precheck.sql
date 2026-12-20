-- READ ONLY. Run before applying 20261221000100. Returns counts only; never returns document text.
WITH issues AS (
  SELECT 'evaluation_missing_target_or_scope_expansion'::text AS check_name, count(*)::bigint AS affected_rows
  FROM public.company_knowledge_items
  WHERE kind = 'evaluation_criteria'
    AND cardinality(COALESCE(target_job_titles, '{}'::text[])) = 0
    AND cardinality(COALESCE(target_grades, '{}'::text[])) = 0
    AND audience_roles <> ARRAY['admin']::text[]
  UNION ALL
  SELECT 'survey_metrics_null_legacy_aggregate_complete', count(*)
  FROM public.company_knowledge_items
  WHERE kind IN ('survey_summary', 'organization_assessment_summary') AND survey_metrics IS NULL
    AND survey_name IS NOT NULL AND survey_period_from IS NOT NULL
    AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
    AND target_population IS NOT NULL AND population_count IS NOT NULL
    AND response_count IS NOT NULL AND response_count <= population_count
    AND usage_scope IS NOT NULL
  UNION ALL
  SELECT 'survey_metrics_null_and_legacy_aggregate_incomplete', count(*)
  FROM public.company_knowledge_items
  WHERE kind IN ('survey_summary', 'organization_assessment_summary') AND survey_metrics IS NULL
    AND NOT (survey_name IS NOT NULL AND survey_period_from IS NOT NULL
      AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
      AND target_population IS NOT NULL AND population_count IS NOT NULL
      AND response_count IS NOT NULL AND response_count <= population_count
      AND usage_scope IS NOT NULL)
  UNION ALL
  SELECT 'survey_metrics_present_but_no_aggregate_questions', count(*)
  FROM public.company_knowledge_items
  WHERE kind IN ('survey_summary', 'organization_assessment_summary') AND survey_metrics IS NOT NULL
    AND (jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') IS DISTINCT FROM 'array'
      OR jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') IS DISTINCT FROM 'array'
      OR (CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'numericQuestions')='array' THEN jsonb_array_length(survey_metrics->'metrics'->'numericQuestions') ELSE 0 END = 0
        AND CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions')='array' THEN jsonb_array_length(survey_metrics->'metrics'->'freeTextQuestions') ELSE 0 END = 0))
  UNION ALL
  SELECT 'existing_evaluation_approved', count(*) FROM public.company_knowledge_items WHERE kind='evaluation_criteria' AND approval_status='approved'
  UNION ALL
  SELECT 'existing_evaluation_draft', count(*) FROM public.company_knowledge_items WHERE kind='evaluation_criteria' AND approval_status='draft'
  UNION ALL
  SELECT 'existing_approved_items', count(*) FROM public.company_knowledge_items WHERE approval_status='approved'
  UNION ALL
  SELECT 'existing_unapproved_drafts', count(*) FROM public.company_knowledge_items WHERE approval_status='draft'
  UNION ALL
  SELECT 'existing_survey_metrics_null', count(*) FROM public.company_knowledge_items WHERE kind IN ('survey_summary','organization_assessment_summary') AND survey_metrics IS NULL
  UNION ALL
  SELECT 'existing_chunks_total', count(*) FROM public.company_knowledge_item_chunks
  UNION ALL
  SELECT 'existing_chunks_reviewed', count(*) FROM public.company_knowledge_item_chunks WHERE reviewed
  UNION ALL
  SELECT 'existing_chunks_unreviewed', count(*) FROM public.company_knowledge_item_chunks WHERE NOT reviewed
  UNION ALL
  SELECT 'evaluation_audience_admin_only', count(*) FROM public.company_knowledge_items WHERE kind='evaluation_criteria' AND audience_roles=ARRAY['admin']::text[]
  UNION ALL
  SELECT 'evaluation_audience_non_admin_with_target', count(*) FROM public.company_knowledge_items WHERE kind='evaluation_criteria' AND audience_roles<>ARRAY['admin']::text[] AND (cardinality(target_job_titles)>0 OR cardinality(target_grades)>0)
)
SELECT check_name, affected_rows FROM issues ORDER BY check_name;
