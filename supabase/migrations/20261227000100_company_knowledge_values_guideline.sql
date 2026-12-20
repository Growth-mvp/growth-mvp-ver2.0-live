BEGIN;

-- Adds the 行動指針・バリュー kind. Legacy official_policy rows stay valid and unchanged,
-- but they are no longer retrieved as company knowledge.
ALTER TABLE public.company_knowledge_items DROP CONSTRAINT IF EXISTS company_knowledge_items_kind_check;
ALTER TABLE public.company_knowledge_items
  ADD CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN (
    'action_guidelines', 'official_policy', 'evaluation_criteria', 'survey_summary',
    'organization_assessment_summary', 'internal_regulation', 'other_internal_material'
  ));

CREATE OR REPLACE FUNCTION public.search_company_knowledge_chunks(
  p_company_id uuid, p_member_role text, p_job_title text, p_grade_label text,
  p_target_verified boolean, p_tokens text[], p_limit integer DEFAULT 100
)
RETURNS TABLE (
  item_id uuid, kind text, title text, source_label text, version_no integer,
  effective_from date, effective_until date, expires_at timestamptz,
  target_job_titles text[], target_grades text[], chunk_id uuid,
  heading text, content text, source_ref text, survey_name text,
  survey_period_from date, survey_period_until date, target_population text,
  population_count integer, response_count integer, usage_scope text,
  survey_metrics jsonb, match_score integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH eligible AS (
    SELECT item.*,
      row_number() OVER (
        PARTITION BY CASE WHEN item.topic_key = 'material'
          THEN item.topic_key || ':' || item.kind || ':' || lower(btrim(item.title))
          ELSE item.topic_key END
        ORDER BY item.version_no DESC, item.effective_from DESC NULLS LAST, item.id DESC
      ) AS version_rank
    FROM public.company_knowledge_items item
    WHERE item.company_id = p_company_id
      AND item.kind IN ('action_guidelines', 'evaluation_criteria', 'survey_summary', 'organization_assessment_summary', 'internal_regulation', 'other_internal_material')
      AND item.approval_status = 'approved' AND item.approved_at IS NOT NULL AND item.revoked_at IS NULL
      AND now() < item.expires_at
      AND (item.effective_from IS NULL OR current_date >= item.effective_from)
      AND (item.effective_until IS NULL OR current_date <= item.effective_until)
      AND p_member_role = ANY(item.audience_roles)
      AND (item.kind IN ('action_guidelines', 'evaluation_criteria', 'survey_summary') OR p_member_role = 'admin' OR cardinality(item.target_job_titles) = 0 OR
        (p_target_verified AND p_job_title IS NOT NULL AND lower(btrim(p_job_title)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_job_titles) AS x))))
      AND (item.kind IN ('action_guidelines', 'evaluation_criteria', 'survey_summary') OR p_member_role = 'admin' OR cardinality(item.target_grades) = 0 OR
        (p_target_verified AND p_grade_label IS NOT NULL AND lower(btrim(p_grade_label)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_grades) AS x))))
  ), tokens AS (
    SELECT DISTINCT lower(token) AS token FROM unnest(COALESCE(p_tokens, ARRAY[]::text[])) AS token
    WHERE char_length(token) >= 2 AND char_length(token) <= 32
  ), scored AS (
    SELECT item.id AS item_id, item.kind, item.title, item.source_label, item.version_no,
      item.effective_from, item.effective_until, item.expires_at, item.target_job_titles, item.target_grades,
      chunk.id AS chunk_id, chunk.heading, chunk.content, chunk.source_ref, item.survey_name,
      item.survey_period_from, item.survey_period_until, item.target_population, item.population_count,
      item.response_count, item.usage_scope, item.survey_metrics,
      (SELECT count(*)::integer FROM tokens token WHERE token.token = ANY(chunk.search_tokens)) AS match_score
    FROM eligible item JOIN public.company_knowledge_item_chunks chunk
      ON chunk.item_id = item.id AND chunk.company_id = p_company_id
    WHERE item.version_rank = 1
      AND chunk.auto_safety_status <> 'held'
      AND (chunk.reviewed OR chunk.auto_safety_status = 'safe')
      AND chunk.search_tokens && COALESCE(p_tokens, ARRAY[]::text[])
  )
  SELECT * FROM scored ORDER BY match_score DESC, version_no DESC, effective_from DESC NULLS LAST, chunk_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
$$;
REVOKE ALL ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) TO service_role;

COMMIT;
