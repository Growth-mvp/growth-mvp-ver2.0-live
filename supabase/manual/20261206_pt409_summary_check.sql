-- 【読み取り専用】PT409移行の主要な確認結果を1行にまとめる（SQL Editor で最後の結果だけが表示される場合の確認用）。
-- 期待値：対象関数数 7、存在数 7、PT409件数 12、40001件数 0、migration_20261206000000_recorded が true。

WITH f AS (
  SELECT fn, to_regprocedure(sig) AS oid
  FROM (VALUES
    ('stage4_plan_documents_guard', 'public.stage4_plan_documents_guard()'),
    ('stage3_confirm_strategy_book', 'public.stage3_confirm_strategy_book(uuid,uuid,uuid,integer,integer,jsonb,jsonb)'),
    ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
    ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
    ('org_alignment_save_topic_draft', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)'),
    ('org_alignment_store_generated_topic', 'public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)'),
    ('org_alignment_save_topic_update', 'public.org_alignment_save_topic_update(uuid,uuid,uuid,uuid,integer,text,jsonb,boolean)')
  ) AS t(fn, sig)
),
d AS (
  SELECT fn, pg_get_functiondef(oid) AS def FROM f WHERE oid IS NOT NULL
)
SELECT
  (SELECT count(*) FROM f) AS 対象関数数,
  (SELECT count(*) FROM d) AS 存在数,
  (SELECT COALESCE(sum((length(def) - length(replace(def, 'PT409', ''))) / 5), 0) FROM d) AS PT409件数,
  (SELECT COALESCE(sum((length(def) - length(replace(def, '40001', ''))) / 5), 0) FROM d) AS "40001件数",
  EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261206000000') AS migration_20261206000000_recorded,
  now() AS checked_at;
