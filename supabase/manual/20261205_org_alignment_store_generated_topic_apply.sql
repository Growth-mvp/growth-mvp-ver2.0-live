-- SQL Editor 用。個別依頼から生成した案を保存する関数を追加する。
-- 既存の依頼・下書き・公開論点の行は変更しない。アプリ更新前に一度実行する。
BEGIN;
DO $pre$
BEGIN
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000100') THEN
    RAISE EXCEPTION '20261205000100 はすでに適用済みです';
  END IF;
  IF to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)') IS NULL
     OR to_regclass('public.org_alignment_topic_drafts') IS NULL THEN
    RAISE EXCEPTION '個別依頼の論点保存に必要なテーブルまたは関数がありません';
  END IF;
END
$pre$;

-- AI生成と個人情報照合に成功した依頼だけを、公開前の論点として保存する。
CREATE FUNCTION public.org_alignment_store_generated_topic(
  p_company uuid, p_actor uuid, p_request uuid, p_expected_revision integer, p_content jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_topic uuid;
  v_revision integer;
  v_state text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_content) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['title', 'summary', 'companyAxis', 'decision']) AS required(field)
    WHERE jsonb_typeof(p_content->field) IS DISTINCT FROM 'string' OR btrim(p_content->>field) = ''
  ) THEN
    RAISE EXCEPTION 'invalid_topic_content' USING ERRCODE = '22023';
  END IF;

  -- 同じ依頼の初回生成を直列化する。個別依頼の対応状態は読み書きしない。
  PERFORM 1 FROM public.org_alignment_requests
  WHERE id = p_request AND company_id = p_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT d.topic_id, d.revision, t.publication_state INTO v_topic, v_revision, v_state
  FROM public.org_alignment_topic_drafts d
  JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id AND t.company_id = d.company_id
  WHERE d.request_id = p_request AND d.company_id = p_company FOR UPDATE OF d;
  IF v_revision IS DISTINCT FROM p_expected_revision OR v_state = 'published' THEN
    RAISE EXCEPTION 'draft_changed' USING ERRCODE = '40001';
  END IF;

  IF v_topic IS NULL THEN
    INSERT INTO public.org_alignment_shared_topics (company_id, title, status, visibility, publication_state, related_case_count)
    VALUES (p_company, '全社論点の下書き', 'in_alignment', 'draft', 'draft', 1) RETURNING id INTO v_topic;
    INSERT INTO public.org_alignment_topic_drafts (topic_id, company_id, request_id, content, revision)
    VALUES (v_topic, p_company, p_request, p_content, 1) RETURNING revision INTO v_revision;
  ELSE
    v_revision := public.org_alignment_save_topic_draft(p_company, p_actor, v_topic, v_revision, 'save', p_content);
  END IF;
  RETURN jsonb_build_object('topicId', v_topic, 'revision', v_revision);
END
$$;

REVOKE ALL ON FUNCTION public.org_alignment_store_generated_topic(uuid, uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_store_generated_topic(uuid, uuid, uuid, integer, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205000100', 'org_alignment_store_generated_topic');

DO $post$
DECLARE
  f regprocedure := 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'::regprocedure;
BEGIN
  IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION '生成案の保存関数の権限が想定と異なります';
  END IF;
END
$post$;
COMMIT;

SELECT version, name FROM supabase_migrations.schema_migrations WHERE version = '20261205000100';
