-- PHASE1 本番適用前の読み取り専用確認（経営者がSupabase SQL Editorで実行）
-- 書込みは行わない。会社ID、メール、顧客本文、認証情報は出力しない。
-- 各ブロックを個別に実行し、結果を保存する。

-- [S1] 対象テーブルの所有者・RLS・必要ロール
BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','progress_logs','story_answers2','company_members')
ORDER BY 1;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT rolname, rolcanlogin
FROM pg_roles
WHERE rolname IN ('anon','authenticated','service_role','authenticator')
ORDER BY 1;
ROLLBACK;

-- [S2] 実効テーブル権限（ロール別・PUBLIC継承を含む）
BEGIN TRANSACTION READ ONLY;
SELECT t.tbl, r.role,
       has_table_privilege(r.role, t.tbl, 'SELECT')     AS sel,
       has_table_privilege(r.role, t.tbl, 'INSERT')     AS ins,
       has_table_privilege(r.role, t.tbl, 'UPDATE')     AS upd,
       has_table_privilege(r.role, t.tbl, 'DELETE')     AS del,
       has_table_privilege(r.role, t.tbl, 'TRUNCATE')   AS trunc,
       has_table_privilege(r.role, t.tbl, 'REFERENCES') AS refs,
       has_table_privilege(r.role, t.tbl, 'TRIGGER')    AS trg
FROM (VALUES ('public.strategy_data'),('public.okrs'),('public.stage4_plan_documents'),
             ('public.progress_logs'),('public.story_answers2')) AS t(tbl)
CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role')) AS r(role)
WHERE to_regclass(t.tbl) IS NOT NULL
ORDER BY 1, 2;
ROLLBACK;

-- [S3] 列単位のACL（PUBLIC / anon / authenticated への付与行数）
BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name,
       COALESCE(gr.rolname, 'PUBLIC') AS grantee,
       acl.privilege_type,
       count(*) AS column_acl_rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
LEFT JOIN pg_roles gr ON gr.oid = acl.grantee
WHERE n.nspname = 'public'
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','progress_logs','story_answers2')
  AND (acl.grantee = 0 OR gr.rolname IN ('anon','authenticated'))
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
ROLLBACK;

-- [S4] RLSポリシー一覧（名称・種類・対象のみ。式は出力しない）
BEGIN TRANSACTION READ ONLY;
SELECT tablename, policyname, permissive, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('strategy_data','okrs','stage4_plan_documents','progress_logs','story_answers2')
ORDER BY tablename, policyname;
ROLLBACK;

-- [S5] トリガー一覧（関数名のみ）
BEGIN TRANSACTION READ ONLY;
SELECT c.relname AS table_name, t.tgname, t.tgenabled, p.proname AS function_name
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE n.nspname = 'public' AND NOT t.tgisinternal
  AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','progress_logs','story_answers2')
ORDER BY 1, 2;
ROLLBACK;

-- [S6] PHASE1関数の存在・所有者・SECURITY DEFINER・EXECUTE権限
BEGIN TRANSACTION READ ONLY;
SELECT n.nspname AS schema_name, p.proname AS function_name,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       p.proconfig AS config,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE (n.nspname = 'public' AND p.proname IN ('save_strategy_data_snapshot','save_strategy_departments_snapshot',
                                              'guard_ambiguous_story_answers2_empty','bump_strategy_data_revision'))
   OR n.nspname = 'rls_private'
ORDER BY 1, 2;
ROLLBACK;

-- [S7] 実行中のAPIトランザクションと pg_cron の有無
BEGIN TRANSACTION READ ONLY;
SELECT count(*) FILTER (WHERE state <> 'idle') AS non_idle_api_sessions,
       max(clock_timestamp() - xact_start) AS oldest_api_transaction_age
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
  AND usename IN ('authenticator','authenticated','service_role');
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT to_regclass('cron.job') IS NOT NULL AS pg_cron_present;
ROLLBACK;

-- [S8] migration履歴（supabase_migrations が無い場合はエラーになるため、その時は省略）
BEGIN TRANSACTION READ ONLY;
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20261201000000'
ORDER BY version;
ROLLBACK;

-- [S9] answers2 の集計（件数のみ）
BEGIN TRANSACTION READ ONLY;
WITH m AS (
  SELECT company_id,
         count(*) FILTER (WHERE answers2 IS NULL) AS null_rows,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) = 0) AS empty_rows,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) > 0) AS nonempty_rows
  FROM public.strategy_data
  GROUP BY company_id
),
l AS (
  SELECT company_id,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) > 0) AS legacy_nonempty
  FROM public.story_answers2
  GROUP BY company_id
),
p AS (
  SELECT coalesce(m.company_id, l.company_id) AS company_id,
         coalesce(m.null_rows, 0) AS null_rows,
         coalesce(m.empty_rows, 0) AS empty_rows,
         coalesce(m.nonempty_rows, 0) AS nonempty_rows,
         coalesce(l.legacy_nonempty, 0) AS legacy_nonempty
  FROM m FULL JOIN l USING (company_id)
)
SELECT count(*) AS companies_total,
       count(*) FILTER (WHERE empty_rows > 0 AND legacy_nonempty > 0) AS ambiguous_empty_main_companies,
       count(*) FILTER (WHERE null_rows > 0 AND legacy_nonempty > 0) AS null_main_legacy_companies,
       count(*) FILTER (WHERE nonempty_rows > 0 AND legacy_nonempty > 0) AS both_nonempty_companies,
       count(*) FILTER (WHERE legacy_nonempty > 0 AND null_rows = 0 AND empty_rows = 0 AND nonempty_rows = 0) AS legacy_only_companies
FROM p;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT count(DISTINCT sa.company_id) AS mismatch_companies
FROM public.story_answers2 sa
JOIN public.strategy_data sd ON sd.company_id = sa.company_id
WHERE jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0
  AND jsonb_typeof(sd.answers2) = 'array' AND jsonb_array_length(sd.answers2) > 0
  AND sa.answers2 IS DISTINCT FROM sd.answers2;
ROLLBACK;

-- 判定の目安
-- ambiguous_empty_main_companies / null_main_legacy_companies / mismatch_companies が 0 でない場合は、本体migrationを適用せず停止する。
-- S2 / S3 / S4 の okrs 行は、本体migration（20261207000100）が PUBLIC/anon の権限剥奪と制限付きポリシーを含むことの比較に使う。
-- okrs緊急ACL（20261207_okrs_acl_emergency_apply.sql）は本体と重複するため、独立適用の要否を本結果で判断する。
