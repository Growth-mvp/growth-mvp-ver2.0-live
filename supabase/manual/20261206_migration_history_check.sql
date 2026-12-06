-- 【読み取り専用】migration 適用履歴の確認。値は変更しない。
-- 期待値：PT409 移行（20261206000000）が記録済み、財務ガード（20261206000100）は承認後に記録される。
-- 既存の org-alignment・stage3 系の履歴は、この移行の前提として記録されていること。

SELECT '移行履歴' AS 項目, version AS 版番号, name AS 名前,
       CASE WHEN version IN (
         '20261204000000', '20261204000100', '20261204000200', '20261204000300',
         '20261205000000', '20261205000100', '20261205000200', '20261206000000')
       THEN '関連（PT409移行の前提を含む）' ELSE '関連なし' END AS 区分
FROM supabase_migrations.schema_migrations
WHERE version >= '20261201000000'
ORDER BY version;

SELECT '前提の確認' AS 項目, v.version AS 版番号,
       CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations s WHERE s.version = v.version)
            THEN '記録あり' ELSE '記録なし（要確認）' END AS 状態
FROM (VALUES ('20261204000000'), ('20261204000100'), ('20261204000200'), ('20261204000300'),
             ('20261205000000'), ('20261205000100'), ('20261205000200'), ('20261206000000')) AS v(version)
ORDER BY v.version;

SELECT 'PT409移行の反映' AS 項目, fn AS 対象,
       CASE WHEN pg_get_functiondef(to_regprocedure(sig)) LIKE '%PT409%'
             AND pg_get_functiondef(to_regprocedure(sig)) NOT LIKE '%40001%'
            THEN 'PT409・40001なし' ELSE '要確認' END AS 状態
FROM (VALUES
  ('stage4_plan_documents_guard', 'public.stage4_plan_documents_guard()'),
  ('stage3_confirm_strategy_book', 'public.stage3_confirm_strategy_book(uuid,uuid,uuid,integer,integer,jsonb,jsonb)'),
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
  ('org_alignment_save_topic_draft', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)'),
  ('org_alignment_store_generated_topic', 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'),
  ('org_alignment_save_topic_update', 'public.org_alignment_save_topic_update(uuid,uuid,uuid,uuid,integer,text,jsonb,boolean)')
) AS t(fn, sig);
