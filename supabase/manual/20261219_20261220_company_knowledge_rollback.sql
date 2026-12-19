-- 切り戻し（会社ナレッジ 20261220000100 → 20261219000100 → 20261218000100 の状態へ戻す）。
-- 注意: chunks テーブル、survey_metrics、content_version の内容は削除される。実行は石原の承認後に限る。
-- 実行前に、取り込み済みデータが無いこと（または保全済みであること）を確認する。
-- 適用は backup-prod.ps1 -Mode Apply（承認済み SHA-256 と一致する場合のみ）。直前のバックアップからの復元も代替手段。
begin;

DO $precondition$
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_knowledge_items WHERE kind IN ('internal_regulation', 'other_internal_material')) THEN
    RAISE EXCEPTION 'rollback_precondition: 追加種別の行が残っている（種別制約を戻せない）';
  END IF;
END
$precondition$;

DROP TRIGGER IF EXISTS company_knowledge_content_write_guard ON public.company_knowledge_items;
DROP FUNCTION IF EXISTS public.guard_company_knowledge_content_write();
DROP FUNCTION IF EXISTS public.save_company_knowledge_draft_with_chunks(uuid, uuid, uuid, integer, jsonb, jsonb, boolean);
DROP FUNCTION IF EXISTS public.approve_company_knowledge_item(uuid, uuid, uuid, integer);
DROP FUNCTION IF EXISTS public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer);
DROP TABLE IF EXISTS public.company_knowledge_item_chunks;
DROP FUNCTION IF EXISTS public.populate_company_knowledge_chunk_tokens();

ALTER TABLE public.company_knowledge_items DROP COLUMN IF EXISTS survey_metrics;
ALTER TABLE public.company_knowledge_items DROP COLUMN IF EXISTS content_version;

ALTER TABLE public.company_knowledge_items DROP CONSTRAINT IF EXISTS company_knowledge_items_kind_check;
ALTER TABLE public.company_knowledge_items ADD CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN (
  'official_policy', 'evaluation_criteria', 'survey_summary', 'organization_assessment_summary'
));

DO $columns$
DECLARE all_columns text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ') INTO all_columns
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_knowledge_items';
  EXECUTE format('REVOKE SELECT (%s) ON public.company_knowledge_items FROM authenticated', all_columns);
END
$columns$;
GRANT SELECT ON public.company_knowledge_items TO authenticated;

DELETE FROM supabase_migrations.schema_migrations WHERE version IN ('20261220000100', '20261219000100');

commit;
