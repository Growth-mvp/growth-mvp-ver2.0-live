-- Restore the preceding ACL without deleting any feedback.
BEGIN;
DROP TRIGGER stage5_feedback_identity_guard ON public.progress_logs;
DROP FUNCTION public.stage5_feedback_identity_guard();
DROP POLICY stage5_feedback_read_guard ON public.progress_logs;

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
