-- 事後確認（読み取りのみ）。適用後に実行し、すべて期待値であることを確認する。
SELECT 'column exists (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_cases' AND column_name = 'private_alignment_draft') AS value;
SELECT 'visibility_mode check includes private (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_alignment_cases_visibility_mode_check' AND pg_get_constraintdef(oid) LIKE '%private%') AS value;
SELECT 'private status check exists (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_alignment_cases_private_status_check') AS value;
SELECT 'guard trigger exists and enabled (expect O)' AS check_name, tgenabled AS value
FROM pg_trigger WHERE tgname = 'org_alignment_cases_private_draft_guard';
SELECT 'save RPC: service_role execute / authenticated / anon / public (expect true,false,false,false)' AS check_name,
  has_function_privilege('service_role', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS service_role,
  has_function_privilege('authenticated', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS anon,
  has_function_privilege('public', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS public_role;
SELECT 'create_request: service_role execute only (expect true,false,false)' AS check_name,
  has_function_privilege('service_role', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS service_role,
  has_function_privilege('authenticated', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS anon;
SELECT 'guard function: no API execute (expect false,false,false)' AS check_name,
  has_function_privilege('authenticated', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS anon,
  has_function_privilege('service_role', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS service_role;
SELECT 'anon table privileges on org_alignment_cases (expect 0)' AS check_name,
  count(*) AS value FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'org_alignment_cases' AND grantee = 'anon';
SELECT 'private drafts stored (count only, expect equals number of private cases)' AS check_name,
  count(*) FILTER (WHERE private_alignment_draft IS NOT NULL) AS drafts, count(*) FILTER (WHERE visibility_mode = 'private') AS private_cases
FROM public.org_alignment_cases;
