-- 【読み取り専用】PT409 変更の適用後確認。値は変更しない。
-- 期待値：全7関数が「存在・PT409あり・40001なし」、所有者・SECURITY DEFINER・search_path が適用前と同じ、移行履歴に記録あり。

SELECT fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '存在しない（要確認）' ELSE '存在' END AS 存在,
       CASE WHEN pg_get_functiondef(to_regprocedure(sig)) LIKE '%PT409%' THEN 'あり' ELSE 'なし（要確認）' END AS PT409,
       CASE WHEN pg_get_functiondef(to_regprocedure(sig)) LIKE '%40001%' THEN 'あり（要確認）' ELSE 'なし' END AS 業務競合の40001,
       CASE WHEN p.prosecdef THEN 'SECURITY DEFINER' ELSE 'INVOKER' END AS 実行権限,
       p.proowner::regrole::text AS 所有者,
       array_to_string(p.proconfig, ',') AS 設定
FROM (VALUES
  ('stage4_plan_documents_guard', 'public.stage4_plan_documents_guard()'),
  ('stage3_confirm_strategy_book', 'public.stage3_confirm_strategy_book(uuid,uuid,uuid,integer,integer,jsonb,jsonb)'),
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
  ('org_alignment_save_topic_draft', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)'),
  ('org_alignment_store_generated_topic', 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'),
  ('org_alignment_save_topic_update', 'public.org_alignment_save_topic_update(uuid,uuid,uuid,uuid,integer,text,jsonb,boolean)')
) AS t(fn, sig)
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(sig);

SELECT '移行履歴' AS 項目,
       CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261206000000')
            THEN '記録あり' ELSE '記録なし（要確認）' END AS 状態;

-- 組織変革の保存先（全社論点）の接続確認。数値は変更前後で一致すること（件数の増減は意図した操作のみ）
SELECT '論点の件数' AS 項目,
       (SELECT count(*) FROM public.org_alignment_shared_topics) AS 論点,
       (SELECT count(*) FROM public.org_alignment_topic_drafts) AS 下書き,
       (SELECT count(*) FROM public.org_alignment_stage_reflection_candidates) AS 反映候補;
