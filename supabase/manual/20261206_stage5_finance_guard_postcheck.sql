-- 【読み取り専用】PR #35 財務実績DBガードの適用後確認。値は変更しない。
-- 期待値：関数2つ・トリガー1つが存在し有効、関数の実行設定が適用版と一致、移行履歴に 20261206000100 が記録済み。

SELECT '関数' AS 項目, fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '存在しない（要確認）' ELSE '存在' END AS 状態,
       CASE WHEN p.prosecdef THEN 'SECURITY DEFINER' ELSE 'INVOKER' END AS 実行権限,
       p.proowner::regrole::text AS 所有者,
       array_to_string(p.proconfig, ',') AS 設定
FROM (VALUES
  ('stage5_finance_actual_entries', 'public.stage5_finance_actual_entries(jsonb,jsonb)'),
  ('stage5_guard_finance_actual_entries', 'public.stage5_guard_finance_actual_entries()')
) AS t(fn, sig)
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(sig);

SELECT 'トリガー' AS 項目, tgname AS 対象,
       CASE WHEN tgenabled = 'O' THEN '有効' ELSE '無効（要確認：' || tgenabled::text || '）' END AS 状態
FROM pg_trigger
WHERE tgrelid = 'public.strategy_data'::regclass AND tgname = 'stage5_finance_actual_entries_guard' AND NOT tgisinternal;

SELECT '移行履歴' AS 項目, version AS 対象, name AS 状態
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261206000000', '20261206000100')
ORDER BY version;

-- 適用前後で同じ件数になること（適用は既存行を書き換えない）。
SELECT '戦略の件数' AS 項目, count(*) AS 件数 FROM public.strategy_data;
