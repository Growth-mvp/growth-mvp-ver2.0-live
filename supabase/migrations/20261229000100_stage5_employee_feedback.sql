-- The live progress_logs ACL combines four permissive policies with three
-- restrictive guards. Both layers must admit a company member's own feedback.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL quote_all_identifiers = off;
SET LOCAL lock_timeout = '5s';

-- Lock before reading the policy catalog so concurrent DDL cannot invalidate
-- the approved baseline between the check and ALTER POLICY.
LOCK TABLE public.progress_logs IN ACCESS EXCLUSIVE MODE;

DO $precheck$
DECLARE
  expected constant text := '5c671f85a09beb12ee11ac2f728b78d676cbc7d7d533996e1cc91344a9461f64';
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
    RAISE EXCEPTION 'progress_logs policy definitions differ from the expected baseline (expected %, got %); no changes applied', expected, actual;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.progress_logs'::regclass)
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgrelid = 'public.progress_logs'::regclass
         AND tgname = 'phase1_progress_logs_identity_guard'
         AND tgfoid = to_regprocedure('public.phase1_progress_logs_identity_guard()')
         AND tgtype = 19 AND tgenabled IN ('O', 'A')
     ) THEN
    RAISE EXCEPTION 'progress_logs RLS or the existing identity guard is inactive; no changes applied';
  END IF;
END
$precheck$;

-- Preserve the permissive policies' existing author, company and OKR checks.
ALTER POLICY progress_logs_insert ON public.progress_logs
  WITH CHECK (
    user_id = auth.uid()
    AND rls_private.is_member(company_id)
    AND okr_id IS NOT NULL
    AND rls_private.okr_in_company(okr_id, company_id)
  );

ALTER POLICY progress_logs_update ON public.progress_logs
  USING (user_id = auth.uid() AND rls_private.is_member(company_id))
  WITH CHECK (
    user_id = auth.uid()
    AND rls_private.is_member(company_id)
    AND okr_id IS NOT NULL
    AND rls_private.okr_in_company(okr_id, company_id)
  );

ALTER POLICY progress_logs_delete ON public.progress_logs
  USING (user_id = auth.uid() AND rls_private.is_member(company_id));

-- Only feedback may use a same-company OKR without the normal assignment
-- check. New feedback is text-only, including through the legacy columns.
ALTER POLICY phase1_progress_insert_guard ON public.progress_logs
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN rls_private.is_feedback(content)
      THEN rls_private.okr_in_company(okr_id, company_id)
        AND score IS NULL AND rating IS NULL AND status IS NULL
        AND nullif(progress_text, '') IS NULL AND nullif(help_request, '') IS NULL
        AND nullif(advice, '') IS NULL AND nullif(rating_comment, '') IS NULL
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  );

ALTER POLICY phase1_progress_update_guard ON public.progress_logs
  USING (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN rls_private.is_feedback(content)
      THEN okr_id IS NULL OR rls_private.okr_in_company(okr_id, company_id)
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  )
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
    AND CASE WHEN rls_private.is_feedback(content)
      THEN rls_private.okr_in_company(okr_id, company_id)
      ELSE rls_private.progress_log_scope_allowed(company_id, okr_id, auth.uid())
    END
  );

ALTER POLICY phase1_progress_delete_guard ON public.progress_logs
  USING (
    user_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = progress_logs.company_id AND m.user_id = auth.uid())
  );

-- Preserve legacy feedback values on edits. Keep the normal progress policy's
-- scope checks and prevent switching a row between feedback and progress.
CREATE FUNCTION public.stage5_feedback_identity_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  old_feedback boolean;
  new_feedback boolean;
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  old_feedback := rls_private.is_feedback(OLD.content);
  new_feedback := rls_private.is_feedback(NEW.content);
  IF old_feedback IS DISTINCT FROM new_feedback
     OR (old_feedback AND ROW(OLD.okr_id, OLD.score, OLD.rating, OLD.status, OLD.progress_text,
                              OLD.help_request, OLD.advice, OLD.rating_comment)
       IS DISTINCT FROM ROW(NEW.okr_id, NEW.score, NEW.rating, NEW.status, NEW.progress_text,
                            NEW.help_request, NEW.advice, NEW.rating_comment)) THEN
    RAISE EXCEPTION 'feedback type, OKR, scores and progress fields are immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.stage5_feedback_identity_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER stage5_feedback_identity_guard BEFORE UPDATE ON public.progress_logs
FOR EACH ROW EXECUTE FUNCTION public.stage5_feedback_identity_guard();

COMMIT;
