-- Read-only. Review the status and definitions before and after applying or
-- rolling back. Any 'review_required' result must be investigated.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL quote_all_identifiers = off;

WITH policy_state AS (
  SELECT count(*) AS policy_count,
         encode(sha256(convert_to(coalesce(jsonb_agg(
           jsonb_build_array(policyname, permissive, cmd, roles, qual, with_check)
           ORDER BY policyname COLLATE "C"
         )::text, '[]'), 'UTF8')), 'hex') AS policy_fingerprint
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'progress_logs'
), table_state AS (
  SELECT c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
         coalesce(bool_or(t.tgname = 'phase1_progress_logs_identity_guard'
           AND t.tgfoid = to_regprocedure('public.phase1_progress_logs_identity_guard()')
           AND t.tgtype = 19 AND t.tgenabled IN ('O', 'A')), false) AS identity_guard_active,
         coalesce(bool_or(t.tgname = 'stage5_feedback_identity_guard'
           AND t.tgfoid = to_regprocedure('public.stage5_feedback_identity_guard()')
           AND t.tgtype = 19 AND t.tgenabled IN ('O', 'A')), false) AS feedback_guard_active,
         coalesce(bool_or(t.tgname = 'stage5_feedback_identity_guard'), false) AS feedback_guard_present
  FROM pg_class c
  LEFT JOIN pg_trigger t ON t.tgrelid = c.oid AND NOT t.tgisinternal
  WHERE c.oid = 'public.progress_logs'::regclass
  GROUP BY c.relrowsecurity, c.relforcerowsecurity
)
SELECT CASE
         WHEN rls_enabled AND identity_guard_active AND NOT feedback_guard_present
           AND policy_fingerprint = '5c671f85a09beb12ee11ac2f728b78d676cbc7d7d533996e1cc91344a9461f64' THEN 'ready_to_apply'
         WHEN rls_enabled AND identity_guard_active AND feedback_guard_active
           AND policy_fingerprint = '7e107e48524d6bc2042373ebc995a82c73dddca1ee1d30b57af718ff13b48d83' THEN 'applied'
         ELSE 'review_required'
       END AS status, policy_count, policy_fingerprint, rls_enabled, rls_forced,
       identity_guard_active, feedback_guard_active
FROM policy_state CROSS JOIN table_state;

SELECT policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('progress_logs', 'okrs')
ORDER BY tablename, policyname;

SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS definition
FROM pg_trigger
WHERE tgrelid = 'public.progress_logs'::regclass AND NOT tgisinternal
ORDER BY tgname;

COMMIT;
