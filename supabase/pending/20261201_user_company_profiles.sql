-- ============================================================
-- 個人プロフィール（user_company_profiles）の新設。
--
-- 方針：
--   - user_id × company_id 単位で保持する（複数企業所属者は企業ごとに別プロフィール）。
--   - 本人のみ参照・作成・更新・削除できる。管理者向けの参照ポリシーは作らない。
--   - 権限（company_members.role）はこの表から変更できない。
--   - チャット本文・要約・個人的な相談内容は保存しない。
--   - 本番未適用。検証環境で適用確認したうえで承認後に適用する。
--
-- 切り戻し：20261201_user_company_profiles_rollback.sql
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_company_profiles (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  position_category text NOT NULL
    CHECK (position_category IN (
      'executive',
      'business_head',
      'dept_manager',
      'project_owner',
      'field_staff',
      'other'
    )),
  job_title text CHECK (job_title IS NULL OR char_length(job_title) <= 100),
  responsibilities text CHECK (responsibilities IS NULL OR char_length(responsibilities) <= 1000),
  consulting_style text NOT NULL DEFAULT 'auto'
    CHECK (consulting_style IN ('concrete', 'collaborative', 'auto')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_id)
);

ALTER TABLE public.user_company_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ucp_select_own ON public.user_company_profiles;
CREATE POLICY ucp_select_own ON public.user_company_profiles
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = user_company_profiles.company_id
    )
  );

DROP POLICY IF EXISTS ucp_insert_own ON public.user_company_profiles;
CREATE POLICY ucp_insert_own ON public.user_company_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = user_company_profiles.company_id
    )
  );

DROP POLICY IF EXISTS ucp_update_own ON public.user_company_profiles;
CREATE POLICY ucp_update_own ON public.user_company_profiles
  FOR UPDATE TO authenticated
  USING (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = user_company_profiles.company_id
    )
  )
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.user_id = auth.uid() AND m.company_id = user_company_profiles.company_id
    )
  );

DROP POLICY IF EXISTS ucp_delete_own ON public.user_company_profiles;
CREATE POLICY ucp_delete_own ON public.user_company_profiles
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.user_company_profiles FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_company_profiles TO authenticated;

COMMIT;
