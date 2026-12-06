-- 【読み取り専用】PT409 変更の適用前確認。値は変更しない。
-- 1) 下の結果を控える。2) 対象7関数の現行定義を pg_get_functiondef で保存しておく（切り戻し用）。
-- 3) 「40001を含む」が「あり」で、関数が「なし」になっていないことを確認してから適用する。

SELECT '関数の定義' AS 項目, fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '存在しない' ELSE '存在' END AS 状態,
       CASE WHEN pg_get_functiondef(to_regprocedure(sig)) LIKE '%40001%' THEN 'あり' ELSE 'なし' END AS 現行に40001を含む,
       CASE WHEN pg_get_functiondef(to_regprocedure(sig)) LIKE '%PT409%' THEN 'あり' ELSE 'なし' END AS 現行にPT409を含む
FROM (VALUES
  ('stage4_plan_documents_guard', 'public.stage4_plan_documents_guard()'),
  ('stage3_confirm_strategy_book', 'public.stage3_confirm_strategy_book(uuid,uuid,uuid,integer,integer,jsonb,jsonb)'),
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
  ('org_alignment_save_topic_draft', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)'),
  ('org_alignment_store_generated_topic', 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'),
  ('org_alignment_save_topic_update', 'public.org_alignment_save_topic_update(uuid,uuid,uuid,uuid,integer,text,jsonb,boolean)')
) AS t(fn, sig);

SELECT '移行履歴' AS 項目, '20261206000000 の記録' AS 対象,
       CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN '移行履歴の表が無い'
            WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261206000000') THEN '記録あり（再適用しない）'
            ELSE '記録なし' END AS 状態;

SELECT '保存先の表' AS 項目, 'stage4_plan_documents の存在' AS 対象,
       CASE WHEN to_regclass('public.stage4_plan_documents') IS NULL THEN 'なし（STAGE4の保存先が未作成）' ELSE 'あり' END AS 状態;

SELECT 'PostgREST' AS 項目, '現在のバージョン' AS 対象, version() AS 状態;

-- 4) 現行定義の全文（結果を保存する）。
-- 照合：保存した全文の 'PT409' を '40001' に読み替えた本文が、20261206_pt409_rollback.sql の関数本文と一致すれば、②を実行してよい。
-- 一致しなければ②を実行せず、既存の本番関数を古い定義で上書きしないこと。差異を石原へ報告する。
SELECT fn AS 対象, pg_get_functiondef(to_regprocedure(sig)) AS 現行定義
FROM (VALUES
  ('stage4_plan_documents_guard', 'public.stage4_plan_documents_guard()'),
  ('stage3_confirm_strategy_book', 'public.stage3_confirm_strategy_book(uuid,uuid,uuid,integer,integer,jsonb,jsonb)'),
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
  ('org_alignment_save_topic_draft', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)'),
  ('org_alignment_store_generated_topic', 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'),
  ('org_alignment_save_topic_update', 'public.org_alignment_save_topic_update(uuid,uuid,uuid,uuid,integer,text,jsonb,boolean)')
) AS t(fn, sig);
