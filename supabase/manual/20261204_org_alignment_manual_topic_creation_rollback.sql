-- 【危険・適用禁止】この SQL の関数定義は業務上の競合を SQLSTATE 40001 で発生させる（PostgREST の無限再試行を誘発する）。
-- 20261206000000_pt409_business_conflict_codes.sql の適用後に実行してはならない。
-- 実行が必要になった場合は、40001 を PT409 に読み替えてから実行する（石原の承認を得ること）。
-- 全社論点の手動作成（migration 20261204000300）の切り戻し。関数を 20261204000100 の時点の定義へ戻し、000300 の履歴を取り消す。
-- 手動作成の論点（関連件数0の下書き）が1件でもあれば中止する。論点・下書きのデータは削除しない（この SQL は表の行を消さない）。
-- 実行の前に：バックアップを取得し、適用後確認SQL（20261204_org_alignment_manual_topic_creation_postcheck.sql）で移行後の状態を確認する。
-- 途中で失敗した場合：エラーを報告する。SQL Editor で結果が表示されなければ、取り消しとして ROLLBACK を実行する。

BEGIN;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000300') THEN
    RAISE EXCEPTION 'abort: 20261204000300 の記録が無い（移行後の状態ではない）';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE t.related_case_count = 0) THEN
    RAISE EXCEPTION 'abort: 手動作成の全社論点が存在するため切り戻さない（データは変更していない）';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') NOT LIKE '%publication_source_missing%' THEN
    RAISE EXCEPTION 'abort: save 関数が移行後の定義ではない';
  END IF;
END
$guard$;

-- ===== 関数を 20261204000100 の定義へ戻す（supabase/migrations/20261204000100_org_alignment_topic_publication.sql と同一の本文） =====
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

-- ===== 履歴の取り消し（本体と同じトランザクション。論点のデータは対象外） =====
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261204000300';

-- ===== 切り戻し後の検査（想定と違えば例外で取り消される） =====
DO $post$
BEGIN
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') LIKE '%publication_source_missing%' THEN
    RAISE EXCEPTION 'post: save 関数が移行後の定義のまま';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') NOT LIKE '%AND (p_action <> ''publish'' OR request_id IS NOT NULL)%' THEN
    RAISE EXCEPTION 'post: save 関数が 000100 の定義ではない';
  END IF;
  IF COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') LIKE '%IF p_request IS NULL%'
     OR COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') NOT LIKE '%completed_request_not_found%' THEN
    RAISE EXCEPTION 'post: create 関数が 000100 の定義ではない';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000300') THEN
    RAISE EXCEPTION 'post: 000300 の履歴が残っている';
  END IF;
END
$post$;

COMMIT;
