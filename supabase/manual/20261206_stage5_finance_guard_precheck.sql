-- 【読み取り専用】PR #35 財務実績DBガードの適用前確認。値は変更しない。
-- 期待値：関数・トリガーが未作成、strategy_data の departments 列がある、PT409 移行（20261206000000）が記録済み。
-- 結果を控える（適用後に比較する「財務実績のある施策数」を含む）。

SELECT '保存先の列' AS 項目, 'strategy_data.departments' AS 対象,
       CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'strategy_data' AND column_name = 'departments')
       THEN 'あり' ELSE 'なし（中止）' END AS 状態;

SELECT '関数' AS 項目, fn AS 対象,
       CASE WHEN to_regprocedure(sig) IS NULL THEN '未作成（適用してよい）' ELSE '既に存在（中止して報告）' END AS 状態
FROM (VALUES
  ('stage5_finance_actual_entries', 'public.stage5_finance_actual_entries(jsonb,jsonb)'),
  ('stage5_guard_finance_actual_entries', 'public.stage5_guard_finance_actual_entries()')
) AS t(fn, sig);

SELECT 'トリガー' AS 項目, tgname AS 対象, 'strategy_data に既に存在（中止して報告）' AS 状態
FROM pg_trigger
WHERE tgrelid = 'public.strategy_data'::regclass AND tgname = 'stage5_finance_actual_entries_guard' AND NOT tgisinternal
UNION ALL
SELECT 'トリガー', '（該当なし）', '未作成（適用してよい）'
WHERE NOT EXISTS (SELECT 1 FROM pg_trigger
  WHERE tgrelid = 'public.strategy_data'::regclass AND tgname = 'stage5_finance_actual_entries_guard' AND NOT tgisinternal);

SELECT '既存のトリガー一覧' AS 項目, tgname AS 対象, tgenabled AS 状態
FROM pg_trigger
WHERE tgrelid = 'public.strategy_data'::regclass AND NOT tgisinternal;

SELECT '移行履歴' AS 項目, version AS 対象, name AS 状態
FROM supabase_migrations.schema_migrations
WHERE version IN ('20261206000000', '20261206000100')
ORDER BY version;

SELECT '戦略の件数（strategy_data の行数）' AS 項目, count(*) AS 件数 FROM public.strategy_data;

SELECT '財務実績のある施策数（適用前の基準値）' AS 項目, count(*) AS 件数
FROM public.strategy_data s,
     jsonb_array_elements(CASE WHEN jsonb_typeof(s.departments) = 'array' THEN s.departments ELSE '[]'::jsonb END) d,
     jsonb_array_elements(CASE WHEN jsonb_typeof(d -> 'projects') = 'array' THEN d -> 'projects' ELSE '[]'::jsonb END) p
WHERE jsonb_typeof(p -> 'financeActuals') = 'array' AND jsonb_array_length(p -> 'financeActuals') > 0;
