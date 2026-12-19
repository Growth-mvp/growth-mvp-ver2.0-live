BEGIN;

-- private cases (including source input and AI analysis) are visible only to their owner.
DROP POLICY IF EXISTS org_alignment_cases_select_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_select_company_scoped ON public.org_alignment_cases
  FOR SELECT TO authenticated
  USING (
    created_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.org_alignment_case_owners o
      WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid()
    )
    OR (visibility_mode <> 'private' AND fn_is_company_admin(company_id))
  );

DROP POLICY IF EXISTS org_alignment_cases_update_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_update_company_scoped ON public.org_alignment_cases
  FOR UPDATE TO authenticated
  USING (
    visibility_mode <> 'private' AND (
      created_by = auth.uid() OR fn_is_company_admin(company_id)
      OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
    )
  )
  WITH CHECK (
    created_by = auth.uid()
    OR (visibility_mode <> 'private' AND fn_is_company_admin(company_id))
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  );

COMMENT ON POLICY org_alignment_cases_update_company_scoped ON public.org_alignment_cases IS
  'private case の直接 UPDATE は所有者を含めて無効。本人の下書き保存は org_alignment_save_private_draft RPC が所有者・会社・状態を確認したうえで service_role として更新する。';

DROP POLICY IF EXISTS org_alignment_cases_delete_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_delete_company_scoped ON public.org_alignment_cases
  FOR DELETE TO authenticated
  USING (
    created_by = auth.uid()
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
    OR (visibility_mode <> 'private' AND fn_is_company_admin(company_id))
  );

COMMENT ON POLICY org_alignment_cases_select_company_scoped ON public.org_alignment_cases IS
  '本人専用 private case は所有者だけに表示する。会社管理者のケース閲覧は private 以外に限定する。';

COMMIT;
