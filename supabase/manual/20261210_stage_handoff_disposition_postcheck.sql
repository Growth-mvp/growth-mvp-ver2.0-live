-- 【読み取り専用】還流課題の対応方法（migration 20261210010000）の適用後確認。値は変更しない。
-- 期待値（適用後）：新規の2関数と履歴テーブルがあり、anon・authenticated は実行・参照できない。status は closed を含む4値。
-- 既存の pending / accepted / rejected の件数は適用前と変わらないこと。
-- 切り戻し後に実行した場合は「存在しない」「旧定義」と表示される（エラーにはならない）。

SELECT fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '存在しない（要確認）' ELSE '存在' END AS 存在,
       CASE WHEN to_regprocedure(sig) IS NULL THEN NULL
            WHEN p.prosecdef THEN 'SECURITY DEFINER' ELSE 'INVOKER（要確認）' END AS 実行権限,
       CASE WHEN to_regprocedure(sig) IS NULL THEN NULL
            WHEN has_function_privilege('authenticated', sig, 'EXECUTE') OR has_function_privilege('anon', sig, 'EXECUTE')
            THEN '公開されている（要確認）' ELSE '非公開（service_role のみ）' END AS 公開範囲
FROM (VALUES
  ('org_alignment_send_stage_handoff', 'public.org_alignment_send_stage_handoff(uuid,uuid,uuid,text,timestamptz)'),
  ('org_alignment_dispose_stage_handoff', 'public.org_alignment_dispose_stage_handoff(uuid,uuid,uuid,text,text,text,text,date,timestamptz)'),
  ('org_alignment_reopen_stage_handoff', 'public.org_alignment_reopen_stage_handoff(uuid,uuid,uuid,text,timestamptz)')
) AS t(fn, sig)
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(sig);

SELECT '履歴テーブル' AS 項目,
       CASE WHEN to_regclass('public.org_alignment_stage_handoff_events') IS NULL THEN '存在しない（要確認）' ELSE '存在' END AS 存在,
       CASE WHEN to_regclass('public.org_alignment_stage_handoff_events') IS NULL THEN NULL
            WHEN (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.org_alignment_stage_handoff_events')) THEN 'RLS 有効'
            ELSE 'RLS 無効（要確認）' END AS RLS,
       CASE WHEN to_regclass('public.org_alignment_stage_handoff_events') IS NULL THEN NULL
            ELSE has_table_privilege('authenticated', 'public.org_alignment_stage_handoff_events', 'SELECT') END AS 認証ユーザーの読取り,
       CASE WHEN to_regclass('public.org_alignment_stage_handoff_events') IS NULL THEN NULL
            ELSE has_table_privilege('anon', 'public.org_alignment_stage_handoff_events', 'SELECT') END AS 匿名の読取り;

SELECT '状態の制約' AS 項目,
       COALESCE((SELECT CASE WHEN pg_get_constraintdef(oid) LIKE '%closed%' THEN '4値（closed を含む）' ELSE '旧定義（要確認）' END
                 FROM pg_constraint
                 WHERE conrelid = 'public.org_alignment_stage_reflection_candidates'::regclass
                   AND conname = 'org_alignment_stage_reflection_candidates_status_check'), '制約なし（要確認）') AS 状態;

SELECT '追加列' AS 項目, count(*) AS 件数
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'org_alignment_stage_reflection_candidates'
  AND column_name IN ('disposition', 'disposition_reason', 'disposition_owner', 'disposition_due_date', 'decided_by', 'decided_at');

SELECT '候補の件数（状態別）' AS 項目, status, count(*) AS 件数
FROM public.org_alignment_stage_reflection_candidates
GROUP BY status
ORDER BY status;

SELECT '移行履歴' AS 項目,
       CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261210010000')
            THEN '記録あり' ELSE '記録なし（適用後に記録する）' END AS 状態;
