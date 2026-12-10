-- 【切り戻し・未適用】還流課題の対応方法（migration 20261210010000）を取り消す。
-- 実行条件：closed（処理済み）の候補と処理履歴が無いこと。ある場合は中止する（記録を消すため、石原の承認と退避が必要）。
-- 追加列（disposition など）は記録を残すため削除しない（null のまま旧アプリから参照されない）。
-- 送信 RPC は 20261206000000_pt409_business_conflict_codes の定義に戻す。

BEGIN;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_alignment_stage_reflection_candidates WHERE status = 'closed') THEN
    RAISE EXCEPTION 'closed の候補があるため切り戻しを中止する（承認と記録の退避が必要）';
  END IF;
  IF to_regclass('public.org_alignment_stage_handoff_events') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.org_alignment_stage_handoff_events) THEN
    RAISE EXCEPTION '処理履歴があるため切り戻しを中止する（承認と記録の退避が必要）';
  END IF;
END
$guard$;

DROP FUNCTION IF EXISTS public.org_alignment_reopen_stage_handoff(uuid, uuid, uuid, text, timestamptz);
DROP FUNCTION IF EXISTS public.org_alignment_dispose_stage_handoff(uuid, uuid, uuid, text, text, text, text, date, timestamptz);
DROP TABLE IF EXISTS public.org_alignment_stage_handoff_events;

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

ALTER TABLE public.org_alignment_stage_reflection_candidates
  DROP CONSTRAINT IF EXISTS org_alignment_stage_reflection_candidates_status_check,
  ADD CONSTRAINT org_alignment_stage_reflection_candidates_status_check
    CHECK (status IN ('pending', 'accepted', 'rejected'));

COMMIT;
