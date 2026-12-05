-- 氏名・所属部署の依頼単位保存（migration 20261205000000）の本番適用。一度だけ実行する。
-- 実行の前に：バックアップを取得し、読み取り確認SQL（20261205_org_alignment_request_identity_readonly_check.sql）の結果がすべて「一致」であることを確認する。
-- 前提が1つでも想定と違えば、本体の前で止まり、何も変更されない（例外で取り消される）。
-- 途中で失敗した場合：エラーメッセージを報告する。SQL Editor の結果が表示されなければ、取り消しとして ROLLBACK を実行する。
-- 本体は supabase/migrations/20261205000000_org_alignment_request_identity.sql と同一。変更する場合は両方を揃える。

BEGIN;

DO $guard$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'precondition: schema_migrations が無い';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000000') THEN
    RAISE EXCEPTION 'already_applied: 20261205000000 は適用済み（再実行しない）';
  END IF;
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version IN ('20261204000000', '20261204000100', '20261204000200', '20261204000300')) <> 4 THEN
    RAISE EXCEPTION 'prerequisite_missing: 20261204000000〜000300 の記録が揃っていない';
  END IF;
  IF to_regclass('public.org_alignment_requests') IS NULL THEN
    RAISE EXCEPTION 'precondition: org_alignment_requests が無い';
  END IF;
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'precondition: 旧 org_alignment_create_request（6引数）が無い';
  END IF;
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'already_applied: 8引数の org_alignment_create_request が既にある';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name IN ('requester_display_name', 'requester_department')) THEN
    RAISE EXCEPTION 'already_applied: 依頼者の列が既にある';
  END IF;
END
$guard$;

-- ===== migration 20261205000000 本体 =====
-- 氏名付き個別依頼の申告情報を依頼単位で保存し、匿名依頼には保存しない。
ALTER TABLE public.org_alignment_requests
  ADD COLUMN IF NOT EXISTS requester_display_name text CHECK (requester_display_name IS NULL OR char_length(btrim(requester_display_name)) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS requester_department text CHECK (requester_department IS NULL OR char_length(requester_department) <= 120);

CREATE OR REPLACE FUNCTION public.org_alignment_create_request(
  p_actor uuid,
  p_company uuid,
  p_case jsonb,
  p_visibility text,
  p_summary text,
  p_client_key text,
  p_requester_name text,
  p_requester_department text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_summary text := btrim(coalesce(p_summary, ''));
  v_existing_request uuid;
  v_existing_case uuid;
  v_owner uuid;
  v_case uuid;
  v_request uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm WHERE cm.company_id = p_company AND cm.user_id = p_actor
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = '42501';
  END IF;
  IF p_visibility NOT IN ('anonymous', 'named') THEN
    RAISE EXCEPTION 'invalid_visibility' USING ERRCODE = '22023';
  END IF;
  IF p_visibility = 'named' AND char_length(btrim(coalesce(p_requester_name, ''))) = 0 THEN
    RAISE EXCEPTION 'requester_name_required' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_summary) = 0 OR char_length(v_summary) > 2000 THEN
    RAISE EXCEPTION 'invalid_summary' USING ERRCODE = '22023';
  END IF;
  IF p_case IS NULL OR coalesce(btrim(p_case->>'situationText'), '') = '' THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  IF p_client_key IS NOT NULL THEN
    SELECT r.id, r.case_id INTO v_existing_request, v_existing_case
    FROM public.org_alignment_requests r WHERE r.client_request_key = p_client_key;
    IF v_existing_request IS NOT NULL THEN
      SELECT coalesce(r.requested_by, q.user_id) INTO v_owner
      FROM public.org_alignment_requests r
      LEFT JOIN public.org_alignment_request_requesters q ON q.request_id = r.id
      WHERE r.id = v_existing_request;
      IF v_owner IS DISTINCT FROM p_actor THEN
        RAISE EXCEPTION 'not_requester' USING ERRCODE = '42501';
      END IF;
      RETURN jsonb_build_object('requestId', v_existing_request, 'caseId', v_existing_case, 'duplicate', true);
    END IF;
  END IF;

  INSERT INTO public.org_alignment_cases (
    company_id, created_by, status, situation_text, my_recognition_text, ideal_text, expectation_text,
    counterparty_type, counterparty_detail, visibility_mode, ai_result, requested_at, updated_at
  ) VALUES (
    p_company, p_actor, 'alignment_requested',
    p_case->>'situationText', p_case->>'myRecognitionText', p_case->>'idealText', p_case->>'expectationText',
    coalesce(p_case->>'counterpartyType', 'unknown'), p_case->>'counterpartyDetail',
    p_visibility, p_case->'aiResult', now(), now()
  )
  RETURNING id INTO v_case;

  INSERT INTO public.org_alignment_requests (company_id, case_id, requested_by, submitted_summary, client_request_key, requester_display_name, requester_department)
  VALUES (
    p_company, v_case, p_actor, v_summary, p_client_key,
    CASE WHEN p_visibility = 'named' THEN btrim(coalesce(p_requester_name, '')) ELSE NULL END,
    CASE WHEN p_visibility = 'named' THEN nullif(btrim(p_requester_department), '') ELSE NULL END
  )
  RETURNING id INTO v_request;

  RETURN jsonb_build_object('requestId', v_request, 'caseId', v_case, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text, text, text) TO service_role;

-- 既存の6引数関数を呼ぶ古いクライアント経路は継続する。新APIのみ8引数関数を利用する。

-- ===== 履歴の記録（本体と同じトランザクション） =====
INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205000000', 'org_alignment_request_identity');

-- ===== 適用後の検査（想定と違えば例外で取り消される） =====
DO $post$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name IN ('requester_display_name', 'requester_department')) <> 2 THEN
    RAISE EXCEPTION 'post: 依頼者の列が2件ではない';
  END IF;
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'post: 旧6引数関数が無い（古いアプリの経路が壊れる）';
  END IF;
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'post: 8引数関数が無い';
  END IF;
  IF has_function_privilege('anon', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'post: 8引数関数の実行権限が想定と違う';
  END IF;
  IF has_column_privilege('authenticated', 'public.org_alignment_requests', 'requester_display_name', 'SELECT')
     OR has_column_privilege('authenticated', 'public.org_alignment_requests', 'requester_department', 'SELECT') THEN
    RAISE EXCEPTION 'post: 利用者に依頼者の列の SELECT が付与されている';
  END IF;
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20261205000000') <> 1 THEN
    RAISE EXCEPTION 'post: 履歴の記録が1件ではない';
  END IF;
END
$post$;

COMMIT;
