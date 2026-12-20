BEGIN;

-- Unknown effective dates remain unknown. A null start date is searchable unless an
-- explicit end date has expired; source material is never assigned an invented date.
ALTER TABLE public.company_knowledge_items ALTER COLUMN effective_from DROP NOT NULL;
ALTER TABLE public.company_knowledge_items DROP CONSTRAINT company_knowledge_evaluation_target_check;
ALTER TABLE public.company_knowledge_items DROP CONSTRAINT company_knowledge_aggregate_only_check;
ALTER TABLE public.company_knowledge_items ADD CONSTRAINT company_knowledge_evaluation_target_check CHECK (
  kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0 OR audience_roles = ARRAY['admin']::text[]
);
ALTER TABLE public.company_knowledge_items ADD CONSTRAINT company_knowledge_aggregate_only_check CHECK (
  kind NOT IN ('survey_summary', 'organization_assessment_summary') OR (
    (
      survey_metrics IS NULL
      AND survey_name IS NOT NULL AND char_length(survey_name) BETWEEN 1 AND 200
      AND survey_period_from IS NOT NULL
      AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
      AND target_population IS NOT NULL AND char_length(target_population) BETWEEN 1 AND 300
      AND population_count IS NOT NULL AND population_count >= 0
      AND response_count IS NOT NULL AND response_count >= 0 AND response_count <= population_count
      AND usage_scope IS NOT NULL AND char_length(usage_scope) BETWEEN 1 AND 500
    )
    OR (
      survey_metrics IS NOT NULL
      AND jsonb_typeof(survey_metrics->'metrics') = 'object'
      AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array', false)
      AND COALESCE(jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array', false)
      AND (CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'numericQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'numericQuestions') ELSE 0 END > 0
        OR CASE WHEN jsonb_typeof(survey_metrics->'metrics'->'freeTextQuestions') = 'array' THEN jsonb_array_length(survey_metrics->'metrics'->'freeTextQuestions') ELSE 0 END > 0)
    )
  )
);
ALTER TABLE public.company_knowledge_item_chunks ADD COLUMN auto_safety_status text NOT NULL DEFAULT 'pending'
  CHECK (auto_safety_status IN ('pending', 'safe', 'held'));
COMMENT ON COLUMN public.company_knowledge_item_chunks.auto_safety_status IS
  'Automated privacy/re-identification screening result. Separate from reviewed, which records deliberate admin review.';
ALTER TABLE public.company_knowledge_items DROP CONSTRAINT company_knowledge_survey_count_check;
ALTER TABLE public.company_knowledge_items ADD CONSTRAINT company_knowledge_survey_count_check CHECK (
  (population_count IS NULL OR population_count >= 0)
  AND (response_count IS NULL OR response_count >= 0)
  AND (population_count IS NULL OR response_count IS NULL OR response_count <= population_count)
);

CREATE OR REPLACE FUNCTION public.company_knowledge_prevent_overlapping_approved_versions()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.approval_status = 'approved' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.company_id::text || ':' || NEW.topic_key, 0));
    IF EXISTS (
      SELECT 1 FROM public.company_knowledge_items existing
      WHERE existing.company_id = NEW.company_id
        AND existing.topic_key = NEW.topic_key
        AND existing.id <> NEW.id
        AND existing.approval_status = 'approved'
        AND COALESCE(existing.effective_until, 'infinity'::date) >= COALESCE(NEW.effective_from, '-infinity'::date)
        AND COALESCE(NEW.effective_until, 'infinity'::date) >= COALESCE(existing.effective_from, '-infinity'::date)
    ) THEN
      RAISE EXCEPTION 'approved_version_period_overlap' USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP POLICY company_knowledge_company_scoped_read ON public.company_knowledge_items;
CREATE POLICY company_knowledge_company_scoped_read
  ON public.company_knowledge_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.company_members membership
      WHERE membership.company_id = company_knowledge_items.company_id
        AND membership.user_id = auth.uid()
        AND (
          membership.role = 'admin'
          OR (
            company_knowledge_items.approval_status = 'approved'
            AND now() < company_knowledge_items.expires_at
            AND (company_knowledge_items.effective_from IS NULL OR current_date >= company_knowledge_items.effective_from)
            AND (company_knowledge_items.effective_until IS NULL OR current_date <= company_knowledge_items.effective_until)
            AND membership.role = ANY(company_knowledge_items.audience_roles)
            AND (
              cardinality(company_knowledge_items.target_job_titles) = 0
              OR EXISTS (
                SELECT 1 FROM public.user_company_profiles profile
                WHERE profile.company_id = membership.company_id AND profile.user_id = membership.user_id
                  AND profile.knowledge_target_verified_at IS NOT NULL
                  AND lower(btrim(profile.job_title)) = ANY(ARRAY(SELECT lower(btrim(value)) FROM unnest(company_knowledge_items.target_job_titles) AS target(value)))
              )
            )
            AND (
              cardinality(company_knowledge_items.target_grades) = 0
              OR EXISTS (
                SELECT 1 FROM public.user_company_profiles profile
                WHERE profile.company_id = membership.company_id AND profile.user_id = membership.user_id
                  AND profile.knowledge_target_verified_at IS NOT NULL
                  AND lower(btrim(profile.grade_label)) = ANY(ARRAY(SELECT lower(btrim(value)) FROM unnest(company_knowledge_items.target_grades) AS target(value)))
              )
            )
          )
        )
    )
  );

-- Approving the parent item is the single administrator action. Its detailed chunks become
-- searchable with it when automatic screening marked them safe or they were reviewed.
-- Chunks held by screening are never searchable, even when reviewed.
CREATE OR REPLACE FUNCTION public.approve_company_knowledge_item(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer
)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  current_version integer;
  draft_expires_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p_company_id AND m.user_id = p_actor_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  SELECT item.content_version, item.expires_at INTO current_version, draft_expires_at
    FROM public.company_knowledge_items item
    WHERE item.id = p_item_id AND item.company_id = p_company_id AND item.approval_status = 'draft' FOR UPDATE;
  IF current_version IS NULL OR current_version <> p_expected_content_version OR draft_expires_at <= now() THEN
    RAISE EXCEPTION 'company_knowledge_approval_conflict' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.company_knowledge_items SET approval_status = 'approved', approved_by = p_actor_id, approved_at = now()
    WHERE id = p_item_id AND company_id = p_company_id AND approval_status = 'draft' AND content_version = p_expected_content_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'company_knowledge_approval_conflict' USING ERRCODE = 'PT409'; END IF;
  RETURN p_expected_content_version;
END $$;
REVOKE ALL ON FUNCTION public.approve_company_knowledge_item(uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_company_knowledge_item(uuid,uuid,uuid,integer) TO service_role;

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
  population_count integer, response_count integer, usage_scope text, match_score integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH eligible AS (
    SELECT item.*, row_number() OVER (PARTITION BY item.topic_key ORDER BY item.version_no DESC, item.effective_from DESC NULLS LAST, item.id DESC) AS version_rank
    FROM public.company_knowledge_items item
    WHERE item.company_id = p_company_id
      AND item.approval_status = 'approved' AND item.approved_at IS NOT NULL AND item.revoked_at IS NULL
      AND now() < item.expires_at
      AND (item.effective_from IS NULL OR current_date >= item.effective_from)
      AND (item.effective_until IS NULL OR current_date <= item.effective_until)
      AND p_member_role = ANY(item.audience_roles)
      AND (cardinality(item.target_job_titles) = 0 OR (p_target_verified AND p_job_title IS NOT NULL AND lower(btrim(p_job_title)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_job_titles) AS x))))
      AND (cardinality(item.target_grades) = 0 OR (p_target_verified AND p_grade_label IS NOT NULL AND lower(btrim(p_grade_label)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_grades) AS x))))
  ), tokens AS (
    SELECT DISTINCT lower(token) AS token FROM unnest(COALESCE(p_tokens, ARRAY[]::text[])) AS token
    WHERE char_length(token) >= 2 AND char_length(token) <= 32
  ), scored AS (
    SELECT item.id AS item_id, item.kind, item.title, item.source_label, item.version_no,
      item.effective_from, item.effective_until, item.expires_at, item.target_job_titles, item.target_grades,
      chunk.id AS chunk_id, chunk.heading, chunk.content, chunk.source_ref, item.survey_name,
      item.survey_period_from, item.survey_period_until, item.target_population, item.population_count,
      item.response_count, item.usage_scope,
      (SELECT count(*)::integer FROM tokens token WHERE token.token = ANY(chunk.search_tokens)) AS match_score
    FROM eligible item JOIN public.company_knowledge_item_chunks chunk ON chunk.item_id = item.id AND chunk.company_id = p_company_id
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


-- The admin's register click approves the summary and stores its detailed chunks. Chunks
-- marked safe by automatic screening, or reviewed, are searchable with the approved parent.
CREATE OR REPLACE FUNCTION public.save_company_knowledge_draft_with_chunks(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer,
  p_item jsonb, p_chunks jsonb, p_mark_chunks_reviewed boolean
)
RETURNS TABLE(item_id uuid, content_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  draft public.company_knowledge_items%ROWTYPE;
  saved_id uuid;
  saved_version integer;
  entry jsonb;
  idx integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p_company_id AND m.user_id = p_actor_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(COALESCE(p_chunks, '[]'::jsonb)) <> 'array' OR jsonb_array_length(COALESCE(p_chunks, '[]'::jsonb)) > 100 THEN
    RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
  END IF;
  draft := jsonb_populate_record(NULL::public.company_knowledge_items, p_item);
  PERFORM set_config('app.company_knowledge_write', 'rpc', true);
  IF p_item_id IS NULL THEN
    IF p_expected_content_version IS NOT NULL THEN
      RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409';
    END IF;
    INSERT INTO public.company_knowledge_items (
      company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
      source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
      survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope, survey_metrics,
      approval_status, created_by
    ) VALUES (
      p_company_id, draft.topic_key, draft.kind, draft.title, draft.summary, draft.version_no, draft.effective_from,
      draft.effective_until, draft.expires_at, draft.source_label, draft.audience_roles, draft.target_job_titles,
      draft.target_grades, draft.survey_name, draft.survey_period_from, draft.survey_period_until,
      draft.survey_questions, draft.target_population, draft.population_count, draft.response_count,
      draft.usage_scope, draft.survey_metrics, 'draft', p_actor_id
    ) RETURNING id, public.company_knowledge_items.content_version INTO saved_id, saved_version;
  ELSE
    UPDATE public.company_knowledge_items item SET
      topic_key = draft.topic_key, kind = draft.kind, title = draft.title, summary = draft.summary,
      version_no = draft.version_no, effective_from = draft.effective_from, effective_until = draft.effective_until,
      expires_at = draft.expires_at, source_label = draft.source_label, audience_roles = draft.audience_roles,
      target_job_titles = draft.target_job_titles, target_grades = draft.target_grades, survey_name = draft.survey_name,
      survey_period_from = draft.survey_period_from, survey_period_until = draft.survey_period_until,
      survey_questions = draft.survey_questions, target_population = draft.target_population,
      population_count = draft.population_count, response_count = draft.response_count, usage_scope = draft.usage_scope,
      survey_metrics = draft.survey_metrics, content_version = item.content_version + 1, updated_at = now()
    WHERE item.id = p_item_id AND item.company_id = p_company_id AND item.approval_status = 'draft'
      AND item.content_version = p_expected_content_version
    RETURNING item.id, item.content_version INTO saved_id, saved_version;
    IF saved_id IS NULL THEN
      RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409';
    END IF;
    DELETE FROM public.company_knowledge_item_chunks AS existing_chunk WHERE existing_chunk.item_id = saved_id AND existing_chunk.company_id = p_company_id;
  END IF;
  INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, source_ref, reviewed, auto_safety_status)
  VALUES (p_company_id, saved_id, idx, '承認済み要約', draft.summary, '__approved_summary__', true, 'safe');
  idx := idx + 1;
  FOR entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_chunks, '[]'::jsonb)) AS value LOOP
    IF char_length(entry->>'heading') NOT BETWEEN 1 AND 200 OR char_length(entry->>'content') NOT BETWEEN 1 AND 4000 OR char_length(COALESCE(entry->>'sourceRef','')) > 160 THEN
      RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, source_ref, reviewed, auto_safety_status)
    VALUES (p_company_id, saved_id, idx, entry->>'heading', entry->>'content', COALESCE(entry->>'sourceRef',''),
      p_mark_chunks_reviewed AND entry->>'autoSafetyStatus' = 'safe',
      CASE WHEN entry->>'autoSafetyStatus' = 'safe' THEN 'safe' WHEN entry->>'autoSafetyStatus' = 'held' THEN 'held' ELSE 'pending' END);
    idx := idx + 1;
  END LOOP;
  RETURN QUERY SELECT saved_id, saved_version;
END $$;
REVOKE ALL ON FUNCTION public.save_company_knowledge_draft_with_chunks(uuid,uuid,uuid,integer,jsonb,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_knowledge_draft_with_chunks(uuid,uuid,uuid,integer,jsonb,jsonb,boolean) TO service_role;

COMMIT;
