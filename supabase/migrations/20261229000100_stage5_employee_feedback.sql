-- Allow company members to write their own feedback against a company OKR.
-- Keep the original OKR authorization for all other progress records.
BEGIN;

ALTER POLICY phase1_progress_insert_guard ON public.progress_logs
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN coalesce(content, '') ~ '^(__META__:[^\n]*\n)?\[FB\]'
      THEN score IS NULL AND rating IS NULL
        AND EXISTS (SELECT 1 FROM public.okrs o WHERE o.id = progress_logs.okr_id AND o.company_id = progress_logs.company_id)
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  );

ALTER POLICY phase1_progress_update_guard ON public.progress_logs
  USING (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN coalesce(content, '') ~ '^(__META__:[^\n]*\n)?\[FB\]'
      THEN okr_id IS NULL OR EXISTS (SELECT 1 FROM public.okrs o WHERE o.id = progress_logs.okr_id AND o.company_id = progress_logs.company_id)
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  )
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN coalesce(content, '') ~ '^(__META__:[^\n]*\n)?\[FB\]'
      THEN okr_id IS NULL OR EXISTS (SELECT 1 FROM public.okrs o WHERE o.id = progress_logs.okr_id AND o.company_id = progress_logs.company_id)
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  );

ALTER POLICY phase1_progress_delete_guard ON public.progress_logs
  USING (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
  );

CREATE POLICY stage5_feedback_read_guard ON public.progress_logs AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    coalesce(content, '') !~ '^(__META__:[^\n]*\n)?\[FB\]'
    OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
  );

-- The broader feedback write rule cannot be used to move a row or change its type.
-- The existing identity guard continues to protect owner and tenant fields.
CREATE FUNCTION public.stage5_feedback_identity_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  old_feedback boolean := coalesce(OLD.content, '') ~ '^(__META__:[^\n]*\n)?\[FB\]';
  new_feedback boolean := coalesce(NEW.content, '') ~ '^(__META__:[^\n]*\n)?\[FB\]';
BEGIN
  IF current_user = 'authenticated' AND (
    old_feedback IS DISTINCT FROM new_feedback
    OR (old_feedback AND (OLD.okr_id IS DISTINCT FROM NEW.okr_id OR OLD.score IS DISTINCT FROM NEW.score OR OLD.rating IS DISTINCT FROM NEW.rating))
  ) THEN
    RAISE EXCEPTION 'feedback type, OKR and score are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stage5_feedback_identity_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER stage5_feedback_identity_guard BEFORE UPDATE ON public.progress_logs
FOR EACH ROW EXECUTE FUNCTION public.stage5_feedback_identity_guard();

COMMIT;
