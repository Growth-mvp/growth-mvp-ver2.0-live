-- Read-only. Run before and after the migration.
-- Before: the three phase1_* guards are restrictive with the previous admin check.
-- After: the write guards retain owner/company checks, INSERT/UPDATE admit feedback
-- for a same-company OKR, and stage5_feedback_read_guard and the identity trigger exist.
SELECT c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c WHERE c.oid = 'public.progress_logs'::regclass;

SELECT policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('progress_logs', 'okrs')
ORDER BY tablename, policyname;

SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.progress_logs'::regclass AND NOT tgisinternal
ORDER BY tgname;
