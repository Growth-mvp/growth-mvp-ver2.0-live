-- 還流課題の処理状況（プロジェクト化しない場合の対応方法）と処理履歴を追加する。
-- 既存の pending / accepted / rejected はそのまま残し、処理済みは closed で表す。

ALTER TABLE public.org_alignment_stage_reflection_candidates
  DROP CONSTRAINT IF EXISTS org_alignment_stage_reflection_candidates_status_check,
  ADD CONSTRAINT org_alignment_stage_reflection_candidates_status_check
    CHECK (status IN ('pending', 'accepted', 'rejected', 'closed')),
  ADD COLUMN IF NOT EXISTS disposition text
    CHECK (disposition IN ('settled', 'routine', 'deferred', 'other', 'not_reflected')),
  ADD COLUMN IF NOT EXISTS disposition_reason text,
  ADD COLUMN IF NOT EXISTS disposition_owner text,
  ADD COLUMN IF NOT EXISTS disposition_due_date date,
  ADD COLUMN IF NOT EXISTS decided_by uuid,
  ADD COLUMN IF NOT EXISTS decided_at timestamptz;

CREATE TABLE IF NOT EXISTS public.org_alignment_stage_handoff_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES public.org_alignment_stage_reflection_candidates(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN ('disposed', 'reopened')),
  disposition text,
  reason text,
  owner text,
  due_date date,
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_alignment_stage_handoff_events_candidate_idx
  ON public.org_alignment_stage_handoff_events (candidate_id, created_at);

ALTER TABLE public.org_alignment_stage_handoff_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_alignment_stage_handoff_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.org_alignment_stage_handoff_events TO service_role;

-- 送信: 処理済みの候補でも、公開版が変わったときは未処理に戻して新しい版を載せる。
CREATE OR REPLACE FUNCTION public.org_alignment_send_stage_handoff(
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
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'PT409';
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
    status = 'pending', disposition = NULL, disposition_reason = NULL, disposition_owner = NULL,
    disposition_due_date = NULL, decided_by = NULL, decided_at = NULL, updated_at = now()
  WHERE org_alignment_stage_reflection_candidates.status IN ('pending', 'closed')
    AND org_alignment_stage_reflection_candidates.source_published_at IS DISTINCT FROM excluded.source_published_at
  RETURNING id INTO v_candidate;

  IF v_candidate IS NULL THEN
    SELECT id INTO v_candidate FROM public.org_alignment_stage_reflection_candidates
    WHERE company_id = p_company AND shared_topic_id = p_topic AND target_stage = p_stage
      AND source_published_at IS NOT NULL;
  END IF;
  RETURN v_candidate;
END $$;

-- 対応方法の決定（プロジェクト化しない / 実行計画に反映しない）。論点本体は閉じない。
CREATE FUNCTION public.org_alignment_dispose_stage_handoff(
  p_company uuid, p_actor uuid, p_candidate uuid, p_stage text, p_disposition text, p_reason text,
  p_owner text, p_due_date date, p_source_published_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_candidate public.org_alignment_stage_reflection_candidates%ROWTYPE;
  v_published_at timestamptz;
  v_reason text := nullif(btrim(p_reason), '');
  v_owner text := nullif(btrim(p_owner), '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role IN ('admin', 'manager')) THEN
    RAISE EXCEPTION 'not_editor' USING ERRCODE = '42501';
  END IF;
  IF p_stage NOT IN ('stage3', 'stage4')
    OR (p_stage = 'stage3' AND p_disposition NOT IN ('settled', 'routine', 'deferred', 'other'))
    OR (p_stage = 'stage4' AND p_disposition <> 'not_reflected') THEN
    RAISE EXCEPTION 'invalid_disposition' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'reason_required' USING ERRCODE = '22023'; END IF;
  IF p_disposition = 'routine' AND v_owner IS NULL THEN RAISE EXCEPTION 'owner_required' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_candidate FROM public.org_alignment_stage_reflection_candidates
  WHERE id = p_candidate AND company_id = p_company AND target_stage = p_stage
    AND source_published_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  SELECT published_at INTO v_published_at FROM public.org_alignment_shared_topics
  WHERE id = v_candidate.shared_topic_id AND company_id = p_company AND publication_state = 'published' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  IF v_candidate.source_published_at IS DISTINCT FROM v_published_at
    OR v_candidate.source_published_at IS DISTINCT FROM p_source_published_at THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'PT409';
  END IF;

  IF v_candidate.status = 'accepted' THEN RAISE EXCEPTION 'already_linked' USING ERRCODE = 'PT409'; END IF;
  IF v_candidate.status = 'closed' AND v_candidate.disposition = p_disposition
    AND v_candidate.disposition_reason IS NOT DISTINCT FROM v_reason
    AND v_candidate.disposition_owner IS NOT DISTINCT FROM v_owner
    AND v_candidate.disposition_due_date IS NOT DISTINCT FROM p_due_date THEN
    -- 二重クリックによる再送は、先に記録された結果をそのまま返す。
    RETURN jsonb_build_object('status', 'closed', 'disposition', v_candidate.disposition);
  END IF;
  IF v_candidate.status <> 'pending' THEN RAISE EXCEPTION 'already_processed' USING ERRCODE = 'PT409'; END IF;

  INSERT INTO public.org_alignment_stage_handoff_events
    (company_id, candidate_id, event, disposition, reason, owner, due_date, actor)
  VALUES (p_company, p_candidate, 'disposed', p_disposition, v_reason, v_owner, p_due_date, p_actor);
  UPDATE public.org_alignment_stage_reflection_candidates
  SET status = 'closed', disposition = p_disposition, disposition_reason = v_reason, disposition_owner = v_owner,
    disposition_due_date = p_due_date, decided_by = p_actor, decided_at = now(), updated_at = now()
  WHERE id = p_candidate AND company_id = p_company;
  RETURN jsonb_build_object('status', 'closed', 'disposition', p_disposition);
END $$;

-- 対応見送り等の候補を、管理者が未処理に戻す。過去の判断は履歴に残す。
CREATE FUNCTION public.org_alignment_reopen_stage_handoff(
  p_company uuid, p_actor uuid, p_candidate uuid, p_stage text, p_source_published_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_candidate public.org_alignment_stage_reflection_candidates%ROWTYPE;
  v_published_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_candidate FROM public.org_alignment_stage_reflection_candidates
  WHERE id = p_candidate AND company_id = p_company AND target_stage = p_stage
    AND source_published_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  SELECT published_at INTO v_published_at FROM public.org_alignment_shared_topics
  WHERE id = v_candidate.shared_topic_id AND company_id = p_company AND publication_state = 'published' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  IF v_candidate.source_published_at IS DISTINCT FROM v_published_at
    OR v_candidate.source_published_at IS DISTINCT FROM p_source_published_at THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'PT409';
  END IF;
  IF v_candidate.status <> 'closed' THEN RAISE EXCEPTION 'not_closed' USING ERRCODE = 'PT409'; END IF;

  INSERT INTO public.org_alignment_stage_handoff_events
    (company_id, candidate_id, event, disposition, reason, owner, due_date, actor)
  VALUES (p_company, p_candidate, 'reopened', v_candidate.disposition, v_candidate.disposition_reason,
    v_candidate.disposition_owner, v_candidate.disposition_due_date, p_actor);
  UPDATE public.org_alignment_stage_reflection_candidates
  SET status = 'pending', disposition = NULL, disposition_reason = NULL, disposition_owner = NULL,
    disposition_due_date = NULL, decided_by = NULL, decided_at = NULL, updated_at = now()
  WHERE id = p_candidate AND company_id = p_company;
  RETURN jsonb_build_object('status', 'pending');
END $$;

REVOKE ALL ON FUNCTION public.org_alignment_send_stage_handoff(uuid, uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_send_stage_handoff(uuid, uuid, uuid, text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.org_alignment_dispose_stage_handoff(uuid, uuid, uuid, text, text, text, text, date, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_dispose_stage_handoff(uuid, uuid, uuid, text, text, text, text, date, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.org_alignment_reopen_stage_handoff(uuid, uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_reopen_stage_handoff(uuid, uuid, uuid, text, timestamptz) TO service_role;
