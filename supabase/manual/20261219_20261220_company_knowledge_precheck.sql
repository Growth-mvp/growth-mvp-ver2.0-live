-- 本番適用前の読み取り専用確認（会社ナレッジ 20261219000100 / 20261220000100）。
-- 実行は backup-prod.ps1 -Mode Query（default_transaction_read_only=on を強制）。個人情報・資料本文は出力しない。

\echo '== 1. 移行履歴: 基盤は適用済み、新規 2 本は未適用（期待: 20261218000100 のみ）'
SELECT version, name FROM supabase_migrations.schema_migrations
WHERE version IN ('20261218000100', '20261219000100', '20261220000100') ORDER BY version;

\echo '== 2. 新規オブジェクトの不在（期待: すべて false / 0 行）'
SELECT to_regclass('public.company_knowledge_item_chunks') IS NOT NULL AS chunks_table_exists;
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'company_knowledge_items'
  AND column_name IN ('survey_metrics', 'content_version');
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN (
  'guard_company_knowledge_content_write', 'save_company_knowledge_draft_with_chunks',
  'approve_company_knowledge_item', 'search_company_knowledge_chunks', 'populate_company_knowledge_chunk_tokens');

\echo '== 3. 基盤の前提（期待: RLS 有効、ポリシー 1 件、authenticated はテーブル全体の SELECT）'
SELECT relrowsecurity AS rls_enabled FROM pg_class WHERE oid = 'public.company_knowledge_items'::regclass;
SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_knowledge_items';
SELECT has_table_privilege('authenticated', 'public.company_knowledge_items', 'SELECT') AS authenticated_select;

\echo '== 4. 既存データ件数（集計のみ。期待: 変更前の件数を記録）'
SELECT approval_status, kind, count(*) AS item_count FROM public.company_knowledge_items
GROUP BY approval_status, kind ORDER BY approval_status, kind;
