-- 事前確認（読み取りのみ）。期待値と一致しなければ適用しない。
SELECT 'private_alignment_draft column exists (expect false)' AS check_name,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_cases' AND column_name = 'private_alignment_draft') AS value;
SELECT 'visibility_mode check definition (expect anonymous, manager_only, named)' AS check_name,
  pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conname = 'org_alignment_cases_visibility_mode_check';
SELECT 'save RPC exists (expect false)' AS check_name, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'org_alignment_save_private_draft') AS value;
SELECT 'private draft guard trigger exists (expect false)' AS check_name, EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'org_alignment_cases_private_draft_guard') AS value;
SELECT 'create_request overloads (expect 2)' AS check_name, count(*) AS value FROM pg_proc WHERE proname = 'org_alignment_create_request';
SELECT 'anon table privileges on org_alignment_cases (expect 0)' AS check_name,
  count(*) AS value FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'org_alignment_cases' AND grantee = 'anon';
SELECT 'org_alignment_case_owners exists (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'org_alignment_case_owners') AS value;
SELECT 'rows by status and visibility' AS check_name, status, visibility_mode, count(*) AS value
FROM public.org_alignment_cases GROUP BY status, visibility_mode ORDER BY 1, 2;
