-- 【読み取り専用】還流課題の対応方法（migration 20261210010000）の適用前確認。値は変更しない。
-- 期待値：既存の送信・採用 RPC が存在し、新規の関数・履歴テーブル・追加列が存在しない。status の制約は3値。

SELECT fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '存在しない（要確認）' ELSE '存在' END AS 存在
FROM (VALUES
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_adopt_stage_handoff', 'public.org_alignment_adopt_stage_handoff(uuid,uuid,uuid,text,uuid,text,boolean,timestamptz)'),
  ('org_alignment_dispose_stage_handoff（新規・存在しないこと）', 'public.org_alignment_dispose_stage_handoff(uuid,uuid,uuid,text,text,text,text,date,timestamptz)'),
  ('org_alignment_reopen_stage_handoff（新規・存在しないこと）', 'public.org_alignment_reopen_stage_handoff(uuid,uuid,uuid,text,timestamptz)')
) AS t(fn, sig);

SELECT '履歴テーブル（新規・存在しないこと）' AS 項目,
       CASE WHEN to_regclass('public.org_alignment_stage_handoff_events') IS NULL THEN '存在しない' ELSE '存在（要確認）' END AS 状態;

SELECT '追加列（新規・存在しないこと）' AS 項目, count(*) AS 件数
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'org_alignment_stage_reflection_candidates'
  AND column_name IN ('disposition', 'disposition_reason', 'disposition_owner', 'disposition_due_date', 'decided_by', 'decided_at');

SELECT '候補の件数（状態別）' AS 項目, status, count(*) AS 件数
FROM public.org_alignment_stage_reflection_candidates
GROUP BY status
ORDER BY status;

SELECT '移行履歴' AS 項目,
       CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261210010000')
            THEN '記録あり（要確認）' ELSE '記録なし' END AS 状態;
