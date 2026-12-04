-- 組織変革ルーム：投稿の所有者情報を、会社の管理者が読めない保護領域へ分離する（フェーズ1：追加のみ）
-- 方式：全件分離（推奨）。所有者は全投稿の作成時に保護領域へ記録し、匿名の投稿では cases.created_by を空にする。
-- 公開範囲の切り替えは所有者の行を作り直さず、created_by の値だけを変える（同じ文の中で作った行は RLS から見えないため）。
-- 既存の行の移行は supabase/manual/20261202_org_alignment_anonymous_backfill.sql で別途行う。

CREATE TABLE IF NOT EXISTS public.org_alignment_case_owners (
  case_id uuid PRIMARY KEY REFERENCES public.org_alignment_cases(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_alignment_case_owners_user_id_idx ON public.org_alignment_case_owners (user_id);

CREATE TABLE IF NOT EXISTS public.org_alignment_request_requesters (
  request_id uuid PRIMARY KEY REFERENCES public.org_alignment_requests(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  case_id uuid NOT NULL REFERENCES public.org_alignment_cases(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_alignment_request_requesters_case_user_key UNIQUE (case_id, user_id)
);

ALTER TABLE public.org_alignment_case_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_alignment_request_requesters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.org_alignment_case_owners FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.org_alignment_request_requesters FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.org_alignment_case_owners TO authenticated;
GRANT SELECT ON public.org_alignment_request_requesters TO authenticated;

DROP POLICY IF EXISTS org_alignment_case_owners_select_own ON public.org_alignment_case_owners;
CREATE POLICY org_alignment_case_owners_select_own ON public.org_alignment_case_owners
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS org_alignment_request_requesters_select_own ON public.org_alignment_request_requesters;
CREATE POLICY org_alignment_request_requesters_select_own ON public.org_alignment_request_requesters
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- 投稿の作成・公開範囲の変更：所有者は必ず保護領域に記録し、匿名の行は created_by を空にする
CREATE OR REPLACE FUNCTION public.org_alignment_cases_anonymity_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_owner uuid;
  v_is_service boolean := coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_actor IS NOT NULL AND NEW.created_by IS NOT NULL AND NEW.created_by <> v_actor THEN
      RAISE EXCEPTION 'created_by must be the caller' USING ERRCODE = '42501';
    END IF;
    v_owner := COALESCE(v_actor, NEW.created_by);
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'case requires an owner' USING ERRCODE = '23502';
    END IF;
    INSERT INTO public.org_alignment_case_owners (case_id, user_id) VALUES (NEW.id, v_owner);
    IF NEW.visibility_mode = 'anonymous' THEN
      NEW.created_by := NULL;
    ELSE
      NEW.created_by := v_owner;
    END IF;
    RETURN NEW;
  END IF;

  SELECT user_id INTO v_owner FROM public.org_alignment_case_owners WHERE case_id = OLD.id;
  IF v_owner IS NULL THEN
    v_owner := OLD.created_by;
  END IF;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'case requires an owner' USING ERRCODE = '23502';
  END IF;

  IF NEW.visibility_mode = 'anonymous' THEN
    NEW.created_by := NULL;
  ELSE
    -- 匿名を解除できるのは投稿者本人だけ（管理者は本人の同意なく解除できない）。サーバー経路は投稿者を確認したうえで呼ぶ
    IF OLD.visibility_mode = 'anonymous' AND v_actor IS DISTINCT FROM v_owner AND NOT v_is_service THEN
      RAISE EXCEPTION 'only the author can change an anonymous case' USING ERRCODE = '42501';
    END IF;
    NEW.created_by := v_owner;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS org_alignment_cases_anonymity_guard ON public.org_alignment_cases;
CREATE TRIGGER org_alignment_cases_anonymity_guard
  BEFORE INSERT OR UPDATE ON public.org_alignment_cases
  FOR EACH ROW EXECUTE FUNCTION public.org_alignment_cases_anonymity_guard();

-- 匿名投稿への本人の依頼は、依頼者を保護領域へ移し、requested_by を空にする（一意性は保護領域で守る）
CREATE OR REPLACE FUNCTION public.org_alignment_requests_requester_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_owner uuid;
  v_anonymous boolean;
BEGIN
  IF v_actor IS NOT NULL AND NEW.requested_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'requested_by must be the caller' USING ERRCODE = '42501';
  END IF;
  IF NEW.requested_by IS NULL THEN
    RAISE EXCEPTION 'requested_by is required' USING ERRCODE = '23502';
  END IF;

  SELECT user_id INTO v_owner FROM public.org_alignment_case_owners WHERE case_id = NEW.case_id;
  SELECT visibility_mode = 'anonymous' INTO v_anonymous FROM public.org_alignment_cases WHERE id = NEW.case_id;
  IF v_anonymous AND v_owner = NEW.requested_by THEN
    INSERT INTO public.org_alignment_request_requesters (request_id, case_id, user_id)
      VALUES (NEW.id, NEW.case_id, NEW.requested_by);
    NEW.requested_by := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS org_alignment_requests_requester_guard ON public.org_alignment_requests;
CREATE TRIGGER org_alignment_requests_requester_guard
  BEFORE INSERT ON public.org_alignment_requests
  FOR EACH ROW EXECUTE FUNCTION public.org_alignment_requests_requester_guard();

-- 投稿のRLS：作成者本人・会社の管理者・所有者の保護領域に記録された本人（自分の履歴の確認・削除）
DROP POLICY IF EXISTS org_alignment_cases_select_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_select_company_scoped ON public.org_alignment_cases
  FOR SELECT TO authenticated
  USING (
    created_by = auth.uid()
    OR fn_is_company_admin(company_id)
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  );

DROP POLICY IF EXISTS org_alignment_cases_insert_own_company ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_insert_own_company ON public.org_alignment_cases
  FOR INSERT TO authenticated
  WITH CHECK (
    (
      (created_by = auth.uid() AND visibility_mode <> 'anonymous')
      OR (visibility_mode = 'anonymous' AND (created_by IS NULL OR created_by = auth.uid()))
    )
    AND is_company_member(company_id, ARRAY['admin'::text, 'member'::text])
  );

DROP POLICY IF EXISTS org_alignment_cases_update_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_update_company_scoped ON public.org_alignment_cases
  FOR UPDATE TO authenticated
  USING (
    created_by = auth.uid()
    OR fn_is_company_admin(company_id)
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  )
  WITH CHECK (
    created_by = auth.uid()
    OR fn_is_company_admin(company_id)
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  );

DROP POLICY IF EXISTS org_alignment_cases_delete_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_delete_company_scoped ON public.org_alignment_cases
  FOR DELETE TO authenticated
  USING (
    created_by = auth.uid()
    OR fn_is_company_admin(company_id)
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  );

-- 依頼のRLS：依頼者本人（匿名依頼は保護領域で判定）と会社の管理者
DROP POLICY IF EXISTS member_insert_org_alignment_requests ON public.org_alignment_requests;
CREATE POLICY member_insert_org_alignment_requests ON public.org_alignment_requests
  FOR INSERT TO public
  WITH CHECK (
    (requested_by = auth.uid() OR requested_by IS NULL)
    AND EXISTS (SELECT 1 FROM public.company_members cm WHERE cm.company_id = org_alignment_requests.company_id AND cm.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM public.org_alignment_cases c WHERE c.id = org_alignment_requests.case_id AND c.company_id = org_alignment_requests.company_id)
  );

DROP POLICY IF EXISTS member_select_own_org_alignment_requests ON public.org_alignment_requests;
CREATE POLICY member_select_own_org_alignment_requests ON public.org_alignment_requests
  FOR SELECT TO public
  USING (
    requested_by = auth.uid()
    OR EXISTS (SELECT 1 FROM public.company_members cm WHERE cm.company_id = org_alignment_requests.company_id AND cm.user_id = auth.uid() AND cm.role = 'admin')
    OR (
      requested_by IS NULL
      AND EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_requests.case_id AND o.user_id = auth.uid())
    )
  );

-- 削除：旧アプリは表へ直接 DELETE し、移行後は作成者列で絞るため、匿名の投稿が消えないのに成功と表示される（残留タブ）。
-- 表の DELETE を外し、旧アプリの削除は権限エラーで失敗として返す。削除は本人確認つきの関数で行う（移行前の新アプリは従来の直接削除を使う）。
CREATE OR REPLACE FUNCTION public.delete_org_alignment_case(p_case_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.org_alignment_cases c
   WHERE c.id = p_case_id
     AND (
       c.created_by = auth.uid()
       OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = c.id AND o.user_id = auth.uid())
     );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_org_alignment_case(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_org_alignment_case(uuid) TO authenticated;
REVOKE DELETE ON public.org_alignment_cases FROM anon, authenticated;
