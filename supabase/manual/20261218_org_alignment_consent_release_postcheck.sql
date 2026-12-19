-- 2026-12-18 組織変革ルーム・会社別RAG（PR #94・#95）の適用後確認。読み取りのみ。
-- 4件の migration（20261218000100〜000400）を順に適用したあと、すべて期待値であることを確認する。

-- Q1 新規表の存在と RLS（期待: 2行、relrowsecurity = true）
SELECT 'Q1 tables and RLS' AS check_name, c.relname, c.relrowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname IN ('company_knowledge_items','org_alignment_consented_ai_knowledge')
ORDER BY c.relname;

-- Q2 表権限（期待: company_knowledge_items は authenticated の SELECT と service_role のみ。consented は service_role のみ）
SELECT 'Q2 table grants' AS check_name, table_name, lower(grantee) AS grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('company_knowledge_items','org_alignment_consented_ai_knowledge')
  AND lower(grantee) IN ('anon','authenticated','public','service_role')
ORDER BY 2, 3, 4;

-- Q3 プロフィールの新規列（期待: 3）
SELECT 'Q3 profile columns (expect 3)' AS check_name, count(*) AS value
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'user_company_profiles'
  AND column_name IN ('grade_label','knowledge_target_verified_at','knowledge_target_verified_by');

-- Q4 トリガー（期待: 2行とも tgenabled = 'O'）
SELECT 'Q4 triggers' AS check_name, t.tgname, c.relname, t.tgenabled
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal
  AND t.tgname IN ('user_company_profiles_knowledge_target_guard','company_knowledge_prevent_overlapping_approved_versions');

-- Q5 トリガー関数は API ロールから実行不可（期待: すべて false）
SELECT 'Q5 trigger functions not executable by API roles' AS check_name, p.proname,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
  has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('guard_user_company_profile_knowledge_target','company_knowledge_prevent_overlapping_approved_versions');

-- Q6 org_alignment_cases のポリシー（期待: select は fn_is_company_admin を含まない＝P3 と同じ。update・delete は private を管理者から除外）
SELECT 'Q6 policies' AS check_name, policyname, cmd, qual, with_check
FROM pg_policies WHERE schemaname = 'public' AND tablename = 'org_alignment_cases'
ORDER BY policyname;
SELECT 'Q6 select has no admin clause (expect true)' AS check_name,
  NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'org_alignment_cases'
    AND policyname = 'org_alignment_cases_select_company_scoped' AND qual LIKE '%fn_is_company_admin%') AS value;

-- Q7 0400 の追加列（期待: 4行。confirmed_content は NOT NULL）
SELECT 'Q7 consented columns' AS check_name, column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'org_alignment_consented_ai_knowledge'
  AND column_name IN ('source_case_id','structured_content','content_version','confirmed_content')
ORDER BY column_name;

-- Q8 件数（新規表は0件。org_alignment_cases は P4 と同じ）
SELECT 'Q8 counts' AS check_name,
  (SELECT count(*) FROM public.company_knowledge_items) AS company_knowledge_items,
  (SELECT count(*) FROM public.org_alignment_consented_ai_knowledge) AS consented_items,
  (SELECT count(*) FROM public.org_alignment_cases) AS cases,
  (SELECT count(*) FROM public.org_alignment_cases WHERE visibility_mode = 'private') AS private_cases;

-- Q9 移行履歴（期待: 4行）。Q1〜Q8 がすべて期待どおりのときだけ、次の INSERT を実行する
SELECT 'Q9 migration history' AS check_name, version, name
FROM supabase_migrations.schema_migrations WHERE version LIKE '202612180%' ORDER BY version;

-- 移行履歴の記録（Q1〜Q8 の確認後に実行）
-- INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
--   ('20261218000100', 'company_knowledge'),
--   ('20261218000200', 'org_alignment_consented_ai_knowledge'),
--   ('20261218000300', 'org_alignment_private_case_guard'),
--   ('20261218000400', 'org_alignment_consented_content_v2');
