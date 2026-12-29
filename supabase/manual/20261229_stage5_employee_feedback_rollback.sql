-- Restore all six changed policy definitions while retaining existing records.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL quote_all_identifiers = off;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.progress_logs IN ACCESS EXCLUSIVE MODE;

DO $rollback_check$
DECLARE
  expected constant text := '7e107e48524d6bc2042373ebc995a82c73dddca1ee1d30b57af718ff13b48d83';
  actual text;
BEGIN
  -- Hash the catalog's policy text under the fixed settings above.
  SELECT encode(sha256(convert_to(coalesce(jsonb_agg(
    jsonb_build_array(policyname, permissive, cmd, roles, qual, with_check)
    ORDER BY policyname COLLATE "C"
  )::text, '[]'), 'UTF8')), 'hex')
  INTO actual
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'progress_logs';

  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'progress_logs policy definitions differ from the expected applied state (expected %, got %); rollback stopped', expected, actual;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.progress_logs'::regclass)
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgrelid = 'public.progress_logs'::regclass
         AND tgname = 'phase1_progress_logs_identity_guard'
         AND tgfoid = to_regprocedure('public.phase1_progress_logs_identity_guard()')
         AND tgtype = 19 AND tgenabled IN ('O', 'A')
     ) THEN
    RAISE EXCEPTION 'progress_logs RLS or the existing identity guard is inactive; rollback stopped';
  END IF;
END
$rollback_check$;

DROP TRIGGER stage5_feedback_identity_guard ON public.progress_logs;
DROP FUNCTION public.stage5_feedback_identity_guard();

ALTER POLICY progress_logs_insert ON public.progress_logs
  with check (
    user_id = auth.uid()
    and rls_private.is_member(company_id)
    and okr_id is not null
    and rls_private.okr_in_company(okr_id, company_id)
    and (not rls_private.is_feedback(content) or rls_private.is_admin(company_id))
  );

ALTER POLICY progress_logs_update ON public.progress_logs
  using (
    user_id = auth.uid()
    and rls_private.is_member(company_id)
    and (not rls_private.is_feedback(content) or rls_private.is_admin(company_id))
  )
  with check (
    user_id = auth.uid()
    and rls_private.is_member(company_id)
    and okr_id is not null
    and rls_private.okr_in_company(okr_id, company_id)
    and (not rls_private.is_feedback(content) or rls_private.is_admin(company_id))
  );

ALTER POLICY progress_logs_delete ON public.progress_logs
  using (
    user_id = auth.uid()
    and rls_private.is_member(company_id)
    and (not rls_private.is_feedback(content) or rls_private.is_admin(company_id))
  );

ALTER POLICY phase1_progress_insert_guard ON public.progress_logs
  WITH CHECK (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );

ALTER POLICY phase1_progress_update_guard ON public.progress_logs
  USING (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  )
  WITH CHECK (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );

ALTER POLICY phase1_progress_delete_guard ON public.progress_logs
  USING (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );
COMMIT;
