BEGIN;

-- 構造化保存は集計値・設問・管理者が一般化した論点だけを含み、回答原文を含めない。
ALTER TABLE public.company_knowledge_items ADD COLUMN survey_metrics jsonb;
COMMENT ON COLUMN public.company_knowledge_items.survey_metrics IS
  '個人回答原文を含まないアンケート集計の再編集用構造化データ。閲覧は会社ナレッジ管理者APIに限定。';

-- テーブル全体の SELECT を取り消し、survey_metrics を除く列だけを authenticated に許可する。
-- 行単位の RLS では列を隠せないため、会社メンバーの直接取得を DB 権限で遮断する。
REVOKE SELECT ON public.company_knowledge_items FROM authenticated;
GRANT SELECT (
  id, company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
  source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
  survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope,
  approval_status, created_by, created_at, updated_at, approved_by, approved_at, revoked_by, revoked_at, content_version
) ON public.company_knowledge_items TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_company_knowledge_content_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE changed boolean;
BEGIN
  changed := NEW.topic_key IS DISTINCT FROM OLD.topic_key OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.effective_until IS DISTINCT FROM OLD.effective_until OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.source_label IS DISTINCT FROM OLD.source_label OR NEW.audience_roles IS DISTINCT FROM OLD.audience_roles
    OR NEW.target_job_titles IS DISTINCT FROM OLD.target_job_titles OR NEW.target_grades IS DISTINCT FROM OLD.target_grades
    OR NEW.survey_questions IS DISTINCT FROM OLD.survey_questions OR NEW.survey_name IS DISTINCT FROM OLD.survey_name
    OR NEW.survey_period_from IS DISTINCT FROM OLD.survey_period_from OR NEW.survey_period_until IS DISTINCT FROM OLD.survey_period_until
    OR NEW.target_population IS DISTINCT FROM OLD.target_population OR NEW.population_count IS DISTINCT FROM OLD.population_count
    OR NEW.response_count IS DISTINCT FROM OLD.response_count OR NEW.usage_scope IS DISTINCT FROM OLD.usage_scope
    OR NEW.survey_metrics IS DISTINCT FROM OLD.survey_metrics;
  IF changed AND (OLD.approval_status = 'approved' OR current_setting('app.company_knowledge_write', true) IS DISTINCT FROM 'rpc') THEN
    RAISE EXCEPTION 'company_knowledge_content_requires_atomic_draft_rpc' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.save_company_knowledge_draft_with_chunks(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer,
  p_item jsonb, p_chunks jsonb, p_mark_chunks_reviewed boolean
)
RETURNS TABLE(item_id uuid, content_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE draft public.company_knowledge_items%ROWTYPE; saved_id uuid; saved_version integer; entry jsonb; idx integer := 0;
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
    IF p_expected_content_version IS NOT NULL THEN RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409'; END IF;
    INSERT INTO public.company_knowledge_items (
      company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
      source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
      survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope, survey_metrics,
      approval_status, created_by
    ) VALUES (
      p_company_id, draft.topic_key, draft.kind, draft.title, draft.summary, draft.version_no, draft.effective_from,
      draft.effective_until, draft.expires_at, draft.source_label, draft.audience_roles, draft.target_job_titles,
      draft.target_grades, draft.survey_name, draft.survey_period_from, draft.survey_period_until,
      draft.survey_questions, draft.target_population, draft.population_count, draft.response_count, draft.usage_scope, draft.survey_metrics,
      'draft', p_actor_id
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
    IF saved_id IS NULL THEN RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409'; END IF;
    DELETE FROM public.company_knowledge_item_chunks existing_chunk WHERE existing_chunk.item_id = saved_id AND existing_chunk.company_id = p_company_id;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_chunks, '[]'::jsonb)) AS value LOOP
    IF char_length(entry->>'heading') NOT BETWEEN 1 AND 200 OR char_length(entry->>'content') NOT BETWEEN 1 AND 4000 OR char_length(COALESCE(entry->>'sourceRef','')) > 160 THEN
      RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, source_ref, reviewed)
    VALUES (p_company_id, saved_id, idx, entry->>'heading', entry->>'content', COALESCE(entry->>'sourceRef',''), p_mark_chunks_reviewed);
    idx := idx + 1;
  END LOOP;
  RETURN QUERY SELECT saved_id, saved_version;
END $$;

COMMIT;
