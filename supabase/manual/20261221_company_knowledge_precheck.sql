-- READ ONLY. Run before applying 20261221000100. Returns counts only; never returns document text.
-- Each violation predicate mirrors the migration CHECK. A CHECK fails only when its predicate is FALSE (NULL passes), so "IS FALSE" is used where NULL must pass.
WITH issues AS (
  SELECT 'evaluation_missing_target_or_scope_expansion'::text AS check_name, count(*)::bigint AS affected_rows
  FROM public.company_knowledge_items
  WHERE (kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0 OR audience_roles = ARRAY['admin']::text[]) IS FALSE
  UNION ALL
  SELECT 'survey_metrics_null_and_legacy_aggregate_incomplete', count(*)
  FROM public.company_knowledge_items
  WHERE kind IN ('survey_summary', 'organization_assessment_summary') AND survey_metrics IS NULL
    AND NOT COALESCE(
      survey_name IS NOT NULL AND char_length(survey_name) BETWEEN 1 AND 200
      AND survey_period_from IS NOT NULL
      AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
      AND target_population IS NOT NULL AND char_length(target_population) BETWEEN 1 AND 300
      AND population_count IS NOT NULL AND population_count >= 0
      AND response_count IS NOT NULL AND response_count >= 0 AND response_count <= population_count
      AND usage_scope IS NOT NULL AND char_length(usage_scope) BETWEEN 1 AND 500
    , false)
  UNION ALL
  SELECT 'survey_metrics_present_but_no_aggregate_questions', count(*)
  FROM public.company_knowledge_items
  WHERE kind IN ('survey_summary', 'organization_assessment_summary') AND survey_metrics IS NOT NULL
    AND NOT COALESCE(
      jsonb_typeof(survey_metrics->'metrics') = 'object'
      AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array', false)
      AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array', false)
      AND (CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'numericQuestions') ELSE 0 END > 0
        OR CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'freeTextQuestions') ELSE 0 END > 0)
    , false)
  UNION ALL
  SELECT 'survey_count_negative_or_response_exceeds_population', count(*)
  FROM public.company_knowledge_items
  WHERE ((population_count IS NULL OR population_count >= 0)
    AND (response_count IS NULL OR response_count >= 0)
    AND (population_count IS NULL OR response_count IS NULL OR response_count <= population_count)) IS FALSE
  UNION ALL
  SELECT 'approved_version_period_overlap_pairs', count(*)
  FROM public.company_knowledge_items a
  JOIN public.company_knowledge_items b
    ON a.company_id = b.company_id AND a.topic_key = b.topic_key AND a.id < b.id
  WHERE a.approval_status = 'approved' AND b.approval_status = 'approved'
    AND COALESCE(a.effective_until, 'infinity'::date) >= COALESCE(b.effective_from, '-infinity'::date)
    AND COALESCE(b.effective_until, 'infinity'::date) >= COALESCE(a.effective_from, '-infinity'::date)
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
