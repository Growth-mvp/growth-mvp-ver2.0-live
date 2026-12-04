-- 集計を使わず、管理者が全社論点を直接作成できるようにする。
-- p_request が指定された場合は、これまでどおり対応完了した依頼に紐づける。
CREATE OR REPLACE FUNCTION public.org_alignment_create_topic_draft(
  p_company uuid, p_actor uuid, p_request uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;

  IF p_request IS NOT NULL THEN
    PERFORM 1 FROM public.org_alignment_requests
    WHERE id = p_request AND company_id = p_company AND status = 'resolved' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'completed_request_not_found' USING ERRCODE = 'P0002';
    END IF;

    SELECT topic_id INTO v_topic FROM public.org_alignment_topic_drafts
    WHERE request_id = p_request AND company_id = p_company;
    IF FOUND THEN RETURN v_topic; END IF;
  END IF;

  INSERT INTO public.org_alignment_shared_topics
    (company_id, title, status, visibility, publication_state, related_case_count)
  VALUES (
    p_company,
    '全社論点の下書き',
    'in_alignment',
    'draft',
    'draft',
    CASE WHEN p_request IS NULL THEN 0 ELSE 1 END
  )
  RETURNING id INTO v_topic;

  INSERT INTO public.org_alignment_topic_drafts (topic_id, company_id, request_id)
  VALUES (v_topic, p_company, p_request);
  RETURN v_topic;
END
$$;

-- 手動作成の下書きも、API側の管理者認証・MFA・個人情報照合後に公開できる。
CREATE OR REPLACE FUNCTION public.org_alignment_save_topic_draft(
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

  -- 依頼由来の下書きは、依頼が削除されて request_id が NULL になっても公開できない。手動作成は関連件数0で区別する。
  IF p_action = 'publish' AND NOT EXISTS (
    SELECT 1 FROM public.org_alignment_topic_drafts d
    JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id
    WHERE d.topic_id = p_topic AND d.company_id = p_company
      AND (d.request_id IS NOT NULL OR t.related_case_count = 0)
  ) THEN
    RAISE EXCEPTION 'publication_source_missing' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.org_alignment_topic_drafts
  SET content = CASE WHEN p_action = 'hide' THEN content ELSE p_content END,
      revision = revision + 1,
      updated_at = now()
  WHERE topic_id = p_topic AND company_id = p_company AND revision = p_revision
  RETURNING revision INTO v_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'draft_changed' USING ERRCODE = '40001';
  END IF;

  IF p_action = 'publish' THEN
    UPDATE public.org_alignment_shared_topics
    SET title = p_content->>'title',
        summary = p_content->>'summary',
        company_axis = p_content->>'companyAxis',
        alignment_result = p_content->>'decision',
        next_actions = CASE WHEN length(p_content->>'actionTitle') > 0 THEN
          jsonb_build_array(jsonb_build_object(
            'title', p_content->>'actionTitle',
            'owner', p_content->>'actionOwner',
            'dueDate', p_content->>'actionDueDate',
            'status', '未着手'))
          ELSE '[]'::jsonb END,
        publication_state = 'published',
        visibility = 'company',
        status = CASE WHEN status IN ('published', 'in_alignment') THEN 'action_planned' ELSE status END,
        published_by = p_actor,
        published_at = now(),
        updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  ELSIF p_action = 'hide' THEN
    UPDATE public.org_alignment_shared_topics
    SET publication_state = 'hidden', visibility = 'draft', updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  END IF;

  RETURN v_revision;
END
$$;

REVOKE ALL ON FUNCTION public.org_alignment_create_topic_draft(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_save_topic_draft(uuid, uuid, uuid, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_create_topic_draft(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_topic_draft(uuid, uuid, uuid, integer, text, jsonb) TO service_role;
