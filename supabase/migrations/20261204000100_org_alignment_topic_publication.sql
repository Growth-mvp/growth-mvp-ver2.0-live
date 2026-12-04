-- 公開状態と進行状況を分ける。NULL は従来の集計と一覧の公開範囲を引き継ぐ既存行。
ALTER TABLE public.org_alignment_shared_topics
  ADD COLUMN IF NOT EXISTS publication_state text
    CHECK (publication_state IN ('draft', 'published', 'hidden'));

-- 公開中の記事の編集内容と依頼へのリンクは、社員向けの表から分離する。
CREATE TABLE public.org_alignment_topic_drafts (
  topic_id uuid PRIMARY KEY REFERENCES public.org_alignment_shared_topics(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  request_id uuid UNIQUE REFERENCES public.org_alignment_requests(id) ON DELETE SET NULL,
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.org_alignment_topic_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_alignment_topic_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.org_alignment_topic_drafts TO service_role;

-- 既存の許可ポリシーが存在しても、管理対象の論点は公開手続きを通す。
CREATE POLICY org_alignment_topic_publication_read ON public.org_alignment_shared_topics
  AS RESTRICTIVE FOR SELECT TO PUBLIC
  USING (publication_state IS NULL OR publication_state = 'published'
    OR public.fn_is_company_admin(company_id));
CREATE POLICY org_alignment_topic_publication_insert ON public.org_alignment_shared_topics
  AS RESTRICTIVE FOR INSERT TO PUBLIC
  WITH CHECK (publication_state IS NULL);
CREATE POLICY org_alignment_topic_publication_update ON public.org_alignment_shared_topics
  AS RESTRICTIVE FOR UPDATE TO PUBLIC
  USING (publication_state IS NULL) WITH CHECK (publication_state IS NULL);
CREATE POLICY org_alignment_topic_publication_delete ON public.org_alignment_shared_topics
  AS RESTRICTIVE FOR DELETE TO PUBLIC
  USING (publication_state IS NULL);

CREATE FUNCTION public.org_alignment_create_topic_draft(
  p_company uuid, p_actor uuid, p_request uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.org_alignment_requests
  WHERE id = p_request AND company_id = p_company AND status = 'resolved' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'completed_request_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT topic_id INTO v_topic FROM public.org_alignment_topic_drafts
  WHERE request_id = p_request AND company_id = p_company;
  IF FOUND THEN RETURN v_topic; END IF;

  -- 本人の入力や名前を公開用の欄へコピーしない。
  INSERT INTO public.org_alignment_shared_topics
    (company_id, title, status, visibility, publication_state, related_case_count)
  VALUES (p_company, '全社論点の下書き', 'in_alignment', 'draft', 'draft', 1)
  RETURNING id INTO v_topic;
  INSERT INTO public.org_alignment_topic_drafts (topic_id, company_id, request_id)
  VALUES (v_topic, p_company, p_request);
  RETURN v_topic;
END $$;

CREATE FUNCTION public.org_alignment_save_topic_draft(
  p_company uuid, p_actor uuid, p_topic uuid, p_revision integer, p_action text, p_content jsonb
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_revision integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('save', 'publish', 'hide') THEN
    RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;

  UPDATE public.org_alignment_topic_drafts
  SET content = CASE WHEN p_action = 'hide' THEN content ELSE p_content END,
      revision = revision + 1, updated_at = now()
  WHERE topic_id = p_topic AND company_id = p_company AND revision = p_revision
    AND (p_action <> 'publish' OR request_id IS NOT NULL)
  RETURNING revision INTO v_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'draft_changed' USING ERRCODE = '40001';
  END IF;

  IF p_action = 'publish' THEN
    UPDATE public.org_alignment_shared_topics
    SET title = p_content->>'title', summary = p_content->>'summary',
        company_axis = p_content->>'companyAxis', alignment_result = p_content->>'decision',
        next_actions = CASE WHEN length(p_content->>'actionTitle') > 0 THEN
          jsonb_build_array(jsonb_build_object(
            'title', p_content->>'actionTitle', 'owner', p_content->>'actionOwner',
            'dueDate', p_content->>'actionDueDate', 'status', '未着手'))
          ELSE '[]'::jsonb END,
        publication_state = 'published', visibility = 'company',
        status = CASE WHEN status IN ('published', 'in_alignment') THEN 'action_planned' ELSE status END,
        published_by = p_actor, published_at = now(), updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  ELSIF p_action = 'hide' THEN
    UPDATE public.org_alignment_shared_topics
    SET publication_state = 'hidden', visibility = 'draft', updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  END IF;
  RETURN v_revision;
END $$;

REVOKE ALL ON FUNCTION public.org_alignment_create_topic_draft(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_save_topic_draft(uuid, uuid, uuid, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_create_topic_draft(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_topic_draft(uuid, uuid, uuid, integer, text, jsonb) TO service_role;
