-- 全社論点の手動作成（migration 20261204000300）の本番適用。一度だけ実行する。
-- 実行の前に：バックアップを取得し、事前確認SQL（20261204_org_alignment_manual_topic_creation_readonly_check.sql）の結果がすべて「一致」であることを確認する。
-- 前提が1つでも想定と違えば、本体の前で止まり、何も変更されない（例外で取り消される）。
-- 途中で失敗した場合：エラーメッセージを報告する。SQL Editor の結果が表示されなければ、取り消しとして ROLLBACK を実行する。

BEGIN;

DO $guard$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'precondition: schema_migrations が無い';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000300') THEN
    RAISE EXCEPTION 'already_applied: 20261204000300 は適用済み（再実行しない）';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000000') THEN
    RAISE EXCEPTION 'prerequisite_missing: 20261204000000 の記録が無い';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000100') THEN
    RAISE EXCEPTION 'prerequisite_missing: 20261204000100 の記録が無い';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000200') THEN
    RAISE EXCEPTION 'prerequisite_missing: 20261204000200 の記録が無い';
  END IF;
  IF to_regclass('public.companies') IS NULL
     OR to_regclass('public.company_members') IS NULL
     OR to_regclass('public.org_alignment_requests') IS NULL
     OR to_regclass('public.org_alignment_shared_topics') IS NULL
     OR to_regclass('public.org_alignment_topic_drafts') IS NULL THEN
    RAISE EXCEPTION 'precondition: 前提の表が無い';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_shared_topics' AND column_name = 'related_case_count') THEN
    RAISE EXCEPTION 'precondition: related_case_count 列が無い';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') NOT LIKE '%completed_request_not_found%'
     OR COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') LIKE '%IF p_request IS NULL%' THEN
    RAISE EXCEPTION 'unexpected_definition: create 関数が想定の定義ではない';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') NOT LIKE '%AND (p_action <> ''publish'' OR request_id IS NOT NULL)%'
     OR COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') LIKE '%publication_source_missing%' THEN
    RAISE EXCEPTION 'unexpected_definition: save 関数が想定の定義ではない';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE t.related_case_count = 0) THEN
    RAISE EXCEPTION 'unexpected_data: 関連件数 0 の下書きが既にある（手動作成の経路は未公開のはず）';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE d.request_id IS NOT NULL AND t.related_case_count < 1) THEN
    RAISE EXCEPTION 'unexpected_data: 依頼由来の下書きで関連件数が 1 未満';
  END IF;
END
$guard$;

-- ===== migration 20261204000300 本体（supabase/migrations/20261204000300_org_alignment_manual_topic_creation.sql と同一） =====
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

-- ===== 履歴の記録（本体と同じトランザクション） =====
INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261204000300', 'org_alignment_manual_topic_creation');

-- ===== 適用後の検査（想定と違えば例外で取り消される） =====
DO $post$
BEGIN
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') NOT LIKE '%publication_source_missing%' THEN
    RAISE EXCEPTION 'post: save 関数が移行後の定義になっていない';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') NOT LIKE '%CASE WHEN p_request IS NULL THEN 0 ELSE 1 END%' THEN
    RAISE EXCEPTION 'post: create 関数が移行後の定義になっていない';
  END IF;
  IF has_function_privilege('anon', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post: save 関数の実行権限が想定と違う';
  END IF;
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20261204000300') <> 1 THEN
    RAISE EXCEPTION 'post: 履歴の記録が1件ではない';
  END IF;
END
$post$;

COMMIT;
