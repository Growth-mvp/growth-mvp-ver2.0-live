-- 2026-12-18 組織変革ルーム・会社別RAG の切り戻し（緊急時のみ。実行には石原の承認が必要）。
-- 1トランザクションで実行する。新規表・列にデータが1件でもあれば RAISE で中止し、何も削除しない。
-- SELECT ポリシーは 20261218000300 で変更していないため、戻すのは UPDATE・DELETE のみ。
-- 40001 や 40P01 は使わない（DB_CHANGE_HISTORY の PT409 ルール）。

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_alignment_consented_ai_knowledge) THEN
    RAISE EXCEPTION 'rollback aborted: org_alignment_consented_ai_knowledge has rows';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_knowledge_items) THEN
    RAISE EXCEPTION 'rollback aborted: company_knowledge_items has rows';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.user_company_profiles
    WHERE grade_label IS NOT NULL OR knowledge_target_verified_at IS NOT NULL OR knowledge_target_verified_by IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'rollback aborted: user_company_profiles has knowledge target values';
  END IF;
END $$;

-- 20261218000300 の UPDATE・DELETE を、20261202000000 の本番定義に戻す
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

-- 20261218000400・000200 の表（列・索引・制約を含む）
DROP TABLE IF EXISTS public.org_alignment_consented_ai_knowledge;

-- 20261218000100 の表と関数
DROP TABLE IF EXISTS public.company_knowledge_items;
DROP FUNCTION IF EXISTS public.company_knowledge_prevent_overlapping_approved_versions();

-- 20261218000100 のプロフィール拡張（トリガー・関数を先に外してから列を外す）
DROP TRIGGER IF EXISTS user_company_profiles_knowledge_target_guard ON public.user_company_profiles;
DROP FUNCTION IF EXISTS public.guard_user_company_profile_knowledge_target();
ALTER TABLE public.user_company_profiles
  DROP COLUMN IF EXISTS knowledge_target_verified_by,
  DROP COLUMN IF EXISTS knowledge_target_verified_at,
  DROP COLUMN IF EXISTS grade_label;

-- 移行履歴の取り消し
DELETE FROM supabase_migrations.schema_migrations
WHERE version IN ('20261218000100','20261218000200','20261218000300','20261218000400');

COMMIT;
