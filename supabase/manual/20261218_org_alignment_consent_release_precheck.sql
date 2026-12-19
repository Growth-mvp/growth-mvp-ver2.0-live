-- 2026-12-18 組織変革ルーム・会社別RAG（PR #94・#95）の適用前確認。読み取りのみ。
-- 出力を保存してから適用する。期待値は各行の注記。

-- P1 移行履歴（20261201・20261202 は記録済み。20261218 は未記録）
SELECT 'P1 migration history' AS check_name, version, name
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261201000000','20261201000100','20261202000000','20261204000000','20261215000100','20261215000200',
                  '20261218000100','20261218000200','20261218000300','20261218000400')
ORDER BY version;
-- 期待: 20261218* は0件。20261204・20261215* は履歴に無くても、P2 の存在確認で本番適用を確認する

-- P2 依存オブジェクトと新規オブジェクトの有無
SELECT
  (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
     AND table_name IN ('companies','company_members','user_company_profiles','org_alignment_cases','org_alignment_case_owners')) AS base_tables_expect_5,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
     AND table_name IN ('company_knowledge_items','org_alignment_consented_ai_knowledge')) AS new_tables_expect_0,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
     AND table_name = 'org_alignment_cases' AND column_name = 'private_alignment_draft') AS draft_column_expect_1,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
     AND table_name = 'user_company_profiles' AND column_name = 'job_title') AS job_title_expect_1,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
     AND table_name = 'user_company_profiles'
     AND column_name IN ('grade_label','knowledge_target_verified_at','knowledge_target_verified_by')) AS new_profile_columns_expect_0,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('fn_is_company_admin','org_alignment_save_private_draft')) AS functions_expect_2;

-- P3 現行の org_alignment_cases のポリシー（20261218000300 の切り戻しに使う。出力を必ず保存する）
-- 期待: select は created_by と所有者のみ（fn_is_company_admin を含まない）
SELECT 'P3 current policies' AS check_name, policyname, cmd, roles, qual, with_check
FROM pg_policies WHERE schemaname = 'public' AND tablename = 'org_alignment_cases'
ORDER BY policyname;

-- P4 件数のみ（個人の内容は出さない）
SELECT 'P4 counts' AS check_name,
  (SELECT count(*) FROM public.org_alignment_cases) AS cases,
  (SELECT count(*) FROM public.org_alignment_cases WHERE visibility_mode = 'private') AS private_cases,
  (SELECT count(*) FROM public.user_company_profiles) AS profiles;
