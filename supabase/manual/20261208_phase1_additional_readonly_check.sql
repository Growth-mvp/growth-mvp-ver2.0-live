-- PHASE1 本番事前確認の追加分（読取り専用・経営者がSupabase SQL Editorで実行）
-- 既存の S1〜S9 と A0〜A5 で確認済みの内容は含めない。会社ID・本文・メールは出力しない。
-- 各ブロックは単独で実行し、結果を保存する。

-- [X1] 対象テーブルの許可ポリシー（PERMISSIVE の有無をコマンド別に確認）
-- 制限付き（RESTRICTIVE）ポリシーだけでは全拒否になるため、各コマンドに許可ポリシーが必要。
BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,
       cmds.cmd,
       count(p.polname) FILTER (WHERE p.polpermissive) AS permissive_policies,
       count(p.polname) FILTER (WHERE NOT p.polpermissive) AS restrictive_policies
FROM (VALUES ('strategy_data'),('okrs'),('progress_logs'),('stage4_plan_documents'),('story_answers2')) AS t(tbl)
JOIN pg_class c ON c.oid = to_regclass('public.' || t.tbl)
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) AS cmds(cmd)
LEFT JOIN pg_policy p ON p.polrelid = c.oid
  AND (p.polcmd = '*' OR p.polcmd = CASE cmds.cmd WHEN 'SELECT' THEN 'r' WHEN 'INSERT' THEN 'a' WHEN 'UPDATE' THEN 'w' WHEN 'DELETE' THEN 'd' END)
GROUP BY c.relname, cmds.cmd
ORDER BY 1, 2;
ROLLBACK;

-- [X2] 未適用の定義の有無（supabase/pending 由来の関数が本番に存在するか。定義本文は出力しない）
BEGIN TRANSACTION READ ONLY;
SELECT p.proname AS function_name,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       (p.prosrc ILIKE '%role%' AND p.prosrc ILIKE '%admin%' AND p.prosrc ILIKE '%manager%') AS has_role_check_text
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('stage4_use_draft', 'save_strategy_data_snapshot', 'save_strategy_departments_snapshot')
ORDER BY 1;
ROLLBACK;

-- [X3] 会社ごとの strategy_data の一意性（同時初回保存による重複行の有無。会社IDは出力しない）
BEGIN TRANSACTION READ ONLY;
SELECT (SELECT count(*) FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'strategy_data'
           AND indexname = 'strategy_data_company_unique') AS company_unique_index_present,
       (SELECT count(*) FROM (
          SELECT company_id FROM public.strategy_data
          WHERE company_id IS NOT NULL
          GROUP BY company_id HAVING count(*) > 1) d) AS companies_with_duplicate_rows;
ROLLBACK;

-- [X4] OKR の一意キーの有無（一般社員のOKR作成が同時に起きた場合の重複防止）
BEGIN TRANSACTION READ ONLY;
SELECT indexname, indexdef LIKE '%UNIQUE%' AS is_unique
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'okrs'
  AND indexname = 'okrs_unique_active_business_key';
ROLLBACK;

-- 判定の目安
-- X1: strategy_data / okrs / progress_logs / stage4_plan_documents の UPDATE・INSERT・SELECT に permissive_policies >= 1 が必要。
--     DELETE は admin/manager 限定の RESTRICTIVE が追加されるため、permissive が 0 でも可（別途判断）。
-- X2: stage4_use_draft が存在し has_role_check_text = false の場合、一般社員が計画ドラフトを書き換えられる（P1）。停止して判断する。
-- X3: companies_with_duplicate_rows > 0 は重大（移行前に解消が必要）。
-- X4: is_unique = false または 0 行の場合、OKRの同時作成で重複が生じ得る（既知の制約として記録）。

-- [X5] stage4_use_draft の実際の役割条件（関数定義の該当行のみ。データは含まない）
-- 'member' を含む行があれば、会員が計画書を差し替えられる状態（移行 20261208000000 で解消する）。
BEGIN TRANSACTION READ ONLY;
SELECT l.line AS role_condition_line
FROM pg_proc p
CROSS JOIN LATERAL regexp_split_to_table(pg_get_functiondef(p.oid), E'\n') AS l(line)
WHERE p.proname = 'stage4_use_draft'
  AND l.line ILIKE '%cm.role%';
ROLLBACK;
