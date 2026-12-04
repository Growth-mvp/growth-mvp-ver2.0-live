-- 既存の反映候補に、公開版から送った候補と正式な保存先の対応を保持する。
ALTER TABLE public.org_alignment_stage_reflection_candidates
  ADD COLUMN source_published_at timestamptz,
  ADD COLUMN adopted_destination jsonb;

CREATE UNIQUE INDEX org_alignment_stage_handoff_topic_stage_key
  ON public.org_alignment_stage_reflection_candidates (shared_topic_id, target_stage)
  WHERE source_published_at IS NOT NULL;

-- 公開済みの候補は、明示的に選んだ項目をAPI経由で返す。旧クライアントから状態を書き換えさせない。
CREATE POLICY org_alignment_stage_handoff_api_only
  ON public.org_alignment_stage_reflection_candidates AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (source_published_at IS NULL) WITH CHECK (source_published_at IS NULL);

CREATE FUNCTION public.org_alignment_send_stage_handoff(
  p_company uuid, p_actor uuid, p_topic uuid, p_stage text, p_published_at timestamptz
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic public.org_alignment_shared_topics%ROWTYPE;
  v_action jsonb;
  v_candidate uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('stage3', 'stage4') THEN
    RAISE EXCEPTION 'invalid_stage' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_topic FROM public.org_alignment_shared_topics
  WHERE id = p_topic AND company_id = p_company AND publication_state = 'published'
    AND source_alignment_insight_id IS NULL
    AND nullif(btrim(alignment_result), '') IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002'; END IF;
  IF v_topic.published_at IS DISTINCT FROM p_published_at OR p_published_at IS NULL THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = '40001';
  END IF;

  v_action := v_topic.next_actions -> 0;
  -- 下書きや依頼の情報は参照せず、公開された対応だけを候補にする。
  INSERT INTO public.org_alignment_stage_reflection_candidates
    (company_id, shared_topic_id, target_stage, candidate_type, title, summary, objective, owner, due_date, source_published_at)
  VALUES (p_company, p_topic, p_stage, CASE WHEN p_stage = 'stage3' THEN 'project' ELSE 'okr' END,
    coalesce(nullif(v_action ->> 'title', ''), v_topic.title), v_topic.alignment_result,
    CASE WHEN p_stage = 'stage4' THEN coalesce(nullif(v_action ->> 'title', ''), v_topic.title) END,
    nullif(v_action ->> 'owner', ''), (nullif(v_action ->> 'dueDate', ''))::date, p_published_at)
  ON CONFLICT (shared_topic_id, target_stage) WHERE source_published_at IS NOT NULL
  DO UPDATE SET title = excluded.title, summary = excluded.summary, objective = excluded.objective,
    owner = excluded.owner, due_date = excluded.due_date, source_published_at = excluded.source_published_at,
    status = 'pending', updated_at = now()
  WHERE org_alignment_stage_reflection_candidates.status = 'pending'
    AND org_alignment_stage_reflection_candidates.source_published_at IS DISTINCT FROM excluded.source_published_at
  RETURNING id INTO v_candidate;

  IF v_candidate IS NULL THEN
    SELECT id INTO v_candidate FROM public.org_alignment_stage_reflection_candidates
    WHERE company_id = p_company AND shared_topic_id = p_topic AND target_stage = p_stage
      AND source_published_at IS NOT NULL;
  END IF;
  RETURN v_candidate;
END $$;

CREATE FUNCTION public.org_alignment_adopt_stage_handoff(
  p_company uuid, p_actor uuid, p_candidate uuid, p_stage text, p_strategy uuid, p_project text, p_document_plan boolean,
  p_source_published_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic_id uuid;
  v_published_at timestamptz;
  v_candidate public.org_alignment_stage_reflection_candidates%ROWTYPE;
  v_departments jsonb;
  v_project jsonb;
  v_department text;
  v_saved boolean := false;
  v_destination jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role IN ('admin', 'manager')) THEN
    RAISE EXCEPTION 'not_editor' USING ERRCODE = '42501';
  END IF;

  SELECT shared_topic_id INTO v_topic_id FROM public.org_alignment_stage_reflection_candidates
  WHERE id = p_candidate AND company_id = p_company AND target_stage = p_stage AND source_published_at IS NOT NULL;
  SELECT published_at INTO v_published_at FROM public.org_alignment_shared_topics
  WHERE id = v_topic_id AND company_id = p_company AND publication_state = 'published' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_candidate FROM public.org_alignment_stage_reflection_candidates WHERE id = p_candidate FOR UPDATE;
  IF v_candidate.status = 'accepted' THEN
    IF v_candidate.adopted_destination ->> 'strategyId' = p_strategy::text
      AND v_candidate.adopted_destination ->> 'projectId' = p_project THEN
      RETURN v_candidate.adopted_destination;
    END IF;
    RAISE EXCEPTION 'already_linked' USING ERRCODE = '40001';
  END IF;
  IF v_candidate.status <> 'pending' OR v_candidate.source_published_at IS DISTINCT FROM v_published_at
    OR v_candidate.source_published_at IS DISTINCT FROM p_source_published_at THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = '40001';
  END IF;

  SELECT departments INTO v_departments FROM public.strategy_data
  WHERE id = p_strategy AND company_id = p_company FOR SHARE;
  IF NOT FOUND OR jsonb_typeof(v_departments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END IF;
  BEGIN
    SELECT project, department ->> 'name' INTO STRICT v_project, v_department
    FROM jsonb_array_elements(v_departments) department
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(department -> 'projects') = 'array' THEN department -> 'projects' ELSE '[]'::jsonb END
    ) project
    WHERE project ->> 'id' = p_project;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END;
  IF nullif(btrim(v_project ->> 'title'), '') IS NULL OR nullif(btrim(v_department), '') IS NULL
    OR coalesce(v_project #>> '{lifecycle,status}', 'ACTIVE') IN ('EXCLUDED', 'STOPPED') THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF p_stage = 'stage4' THEN
    IF p_document_plan THEN
      -- 文書型の表は従来版の環境には存在しない。
      IF to_regclass('public.stage4_plan_documents') IS NOT NULL THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.stage4_plan_documents
          WHERE company_id = $1 AND strategy_id = $2 AND project_id = $3 AND status = ''DRAFT'' FOR SHARE)'
          INTO v_saved USING p_company, p_strategy, p_project;
      END IF;
    ELSE
      SELECT EXISTS (SELECT 1 FROM public.okrs WHERE company_id = p_company
        AND strategy_id = p_strategy AND project_id = p_project AND NOT coalesce(is_deleted, false) FOR SHARE)
        OR coalesce(v_project ->> 'planStatus' IN ('review', 'approved'), false) INTO v_saved;
    END IF;
    IF NOT v_saved THEN RAISE EXCEPTION 'plan_not_saved' USING ERRCODE = '40001'; END IF;
  END IF;

  v_destination := jsonb_build_object('strategyId', p_strategy, 'projectId', p_project,
    'projectTitle', v_project ->> 'title', 'departmentName', v_department);
  UPDATE public.org_alignment_stage_reflection_candidates
  SET status = 'accepted', adopted_destination = v_destination, accepted_at = now(), updated_at = now()
  WHERE id = p_candidate AND company_id = p_company;
  RETURN v_destination;
END $$;

REVOKE ALL ON FUNCTION public.org_alignment_send_stage_handoff(uuid, uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_adopt_stage_handoff(uuid, uuid, uuid, text, uuid, text, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_send_stage_handoff(uuid, uuid, uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_adopt_stage_handoff(uuid, uuid, uuid, text, uuid, text, boolean, timestamptz) TO service_role;
