-- 本番適用後の読み取り専用確認（会社ナレッジ 20261219000100 / 20261220000100）。
-- 隔離DBで同じ内容を事前検証済み。実行は backup-prod.ps1 -Mode Query。個人情報・資料本文は出力しない。

\echo '== 1. 移行履歴（期待: 新規 2 本が記録されている）'
SELECT version, name FROM supabase_migrations.schema_migrations
WHERE version IN ('20261219000100', '20261220000100') ORDER BY version;

\echo '== 2. survey_metrics と content_version（期待: survey_metrics=jsonb, content_version=integer）'
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'company_knowledge_items'
  AND column_name IN ('survey_metrics', 'content_version') ORDER BY column_name;

\echo '== 3. survey_metrics を authenticated が読めない（期待: false）。authenticated が参照できない列は survey_metrics の 1 列だけ（期待: 1 行、列名 survey_metrics）'
SELECT has_column_privilege('authenticated', 'public.company_knowledge_items', 'survey_metrics', 'SELECT') AS authenticated_can_read_survey_metrics;
SELECT column_name FROM information_schema.columns c
WHERE c.table_schema = 'public' AND c.table_name = 'company_knowledge_items'
  AND NOT has_column_privilege('authenticated', 'public.company_knowledge_items', c.column_name, 'SELECT')
ORDER BY 1;

\echo '== 4. service_role は survey_metrics を読める（期待: true）'
SELECT has_column_privilege('service_role', 'public.company_knowledge_items', 'survey_metrics', 'SELECT') AS service_role_can_read_survey_metrics;

\echo '== 5. chunks テーブル（期待: RLS 有効、authenticated は権限なし、service_role は全権限）'
SELECT relrowsecurity AS rls_enabled FROM pg_class WHERE oid = 'public.company_knowledge_item_chunks'::regclass;
SELECT has_table_privilege('authenticated', 'public.company_knowledge_item_chunks', 'SELECT') AS authenticated_select,
       has_table_privilege('service_role', 'public.company_knowledge_item_chunks', 'SELECT') AS service_select;

\echo '== 6. 関数（期待: 4 関数とも存在。SECURITY DEFINER。authenticated は実行不可、service_role は実行可）'
SELECT p.proname, p.prosecdef AS security_definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN (
  'save_company_knowledge_draft_with_chunks', 'approve_company_knowledge_item', 'search_company_knowledge_chunks',
  'guard_company_knowledge_content_write')
ORDER BY p.proname;

\echo '== 7. 種別制約（期待: 6 種別すべてを許可）'
SELECT pg_get_constraintdef(oid) AS kind_check FROM pg_constraint
WHERE conrelid = 'public.company_knowledge_items'::regclass AND conname = 'company_knowledge_items_kind_check';

\echo '== 8. 既存ポリシーの維持（期待: 1 件）'
SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_knowledge_items';

\echo '== 9. 既存データ件数（期待: 適用前 precheck と同じ件数）'
SELECT approval_status, kind, count(*) AS item_count FROM public.company_knowledge_items
GROUP BY approval_status, kind ORDER BY approval_status, kind;
