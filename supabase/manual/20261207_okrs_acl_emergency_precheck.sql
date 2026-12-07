-- GROWTH SHIFT PHASE1-C-1: okrsテーブルの最小権限化・適用前確認
-- 読み取り専用。顧客行は参照しない。
--
-- 本番実行は別途承認されるまで禁止。このファイルは実行しない。
-- 適用前に結果を保存し、特に raw_acl / direct_grants / restore_grants_sql を保全する。
-- applyは authenticated の既存CRUD、service_roleの全7権限、RLS有効を前提に拒否安全で停止する。
--
-- 実行方法: Supabase SQL Editorで各BEGIN〜ROLLBACKブロックを個別実行する。

-- 1. 接続先・対象表・所有者・RLS
BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database_name,
       current_user AS executing_role,
       session_user AS session_role,
       current_setting('transaction_read_only') AS transaction_read_only,
       c.oid::regclass AS target_table,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls,
       c.relacl AS raw_acl
FROM pg_class c
WHERE c.oid = to_regclass('public.okrs');
ROLLBACK;

-- 2. anon/authenticated/service_roleの実効テーブル権限
-- has_table_privilegeはPUBLICおよび継承role経由も含むACL実効値を返す（RLS評価ではない）。
BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,
       p.privilege,
       has_table_privilege(r.rolname, 'public.okrs', p.privilege) AS effective_privilege
FROM pg_roles r
CROSS JOIN (VALUES
  ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
  ('TRUNCATE'), ('TRIGGER'), ('REFERENCES')
) AS p(privilege)
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
  AND to_regclass('public.okrs') IS NOT NULL
ORDER BY r.rolname, p.privilege;
ROLLBACK;

-- 3. role別の直接ACL。PUBLICはgrantee_oid=0として表示する。
BEGIN TRANSACTION READ ONLY;
SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       grantor.rolname AS grantor,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(c.relacl) AS acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
LEFT JOIN pg_roles grantor ON grantor.oid = acl.grantor
WHERE c.oid = to_regclass('public.okrs')
  AND c.relacl IS NOT NULL
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY grantee, acl.privilege_type, grantor;
ROLLBACK;

-- 3b. 列単位ACL。PUBLIC/anonの残存確認と、rollback用の事前記録に使う。
BEGIN TRANSACTION READ ONLY;
SELECT a.attname AS column_name,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
WHERE c.oid = to_regclass('public.okrs')
  AND a.attacl IS NOT NULL
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY a.attname,
         CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END,
         acl.privilege_type;
ROLLBACK;

-- 3c. anon/authenticated各列の実効権限。role membershipも含む。
BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,
       a.attname AS column_name,
       p.privilege,
       has_column_privilege(r.rolname, c.oid, a.attnum, p.privilege) AS effective_privilege
FROM pg_roles r
CROSS JOIN pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(privilege)
WHERE r.rolname IN ('anon', 'authenticated')
  AND c.oid = to_regclass('public.okrs')
ORDER BY r.rolname, a.attname, p.privilege;
ROLLBACK;

-- 4. RLS/policy/triggerの適用前状態（適用後に同じ結果と比較する）
BEGIN TRANSACTION READ ONLY;
SELECT jsonb_build_object(
  'policies', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', policyname, 'permissive', permissive, 'roles', roles, 'command', cmd,
      'using', qual, 'with_check', with_check
    ) ORDER BY policyname)
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'okrs'
  ), '[]'::jsonb),
  'triggers', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', t.tgname, 'enabled', t.tgenabled::text,
      'definition', pg_get_triggerdef(t.oid, true)
    ) ORDER BY t.tgname)
    FROM pg_trigger t
    WHERE t.tgrelid = to_regclass('public.okrs') AND NOT t.tgisinternal
  ), '[]'::jsonb)
) AS rls_and_trigger_baseline;
ROLLBACK;

-- 5. SQL-ready rollback GRANT statements for the direct grants that existed before apply.
-- Preserve this exact output. Rollback will restore only these precheck-observed table and column grants.
-- Grantor identity is not recreated; privilege and grant-option state are.
BEGIN TRANSACTION READ ONLY;
WITH table_grants AS (
  SELECT format('GRANT %s ON TABLE public.okrs TO %s%s;',
           acl.privilege_type,
           CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE format('%I', grantee.rolname) END,
           CASE WHEN acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS statement,
         acl.grantee::text AS grantee_key, acl.privilege_type AS privilege_key
  FROM pg_class c
  CROSS JOIN LATERAL aclexplode(c.relacl) AS acl
  LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
  WHERE c.oid = to_regclass('public.okrs') AND c.relacl IS NOT NULL
    AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated'))
), column_grants AS (
  SELECT format('GRANT %s (%I) ON TABLE public.okrs TO %s%s;',
           acl.privilege_type, a.attname,
           CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE format('%I', grantee.rolname) END,
           CASE WHEN acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS statement,
         acl.grantee::text AS grantee_key,
         a.attname || ':' || acl.privilege_type AS privilege_key
  FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
  LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
  WHERE c.oid = to_regclass('public.okrs') AND a.attacl IS NOT NULL
    AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated'))
), all_grants AS (
  SELECT statement, grantee_key, privilege_key FROM table_grants
  UNION ALL
  SELECT statement, grantee_key, privilege_key FROM column_grants
)
SELECT COALESCE(string_agg(statement, E'\n' ORDER BY grantee_key, privilege_key), '') AS restore_grants_sql
FROM all_grants;
ROLLBACK;

-- 適用前の成立条件（ひとつでも満たさない場合はapplyを実行しない）:
-- 1) 接続先・対象表が正しい。current_userはpostgres。public.okrsのownerはpostgres。
-- 2) RLSは有効。company_id条件の既存RLS policyを結果から保存する。
-- 3) authenticatedのSELECT/INSERT/UPDATE/DELETEがすべて実効true。
-- 4) PUBLIC/anon ACLからservice_roleに実効権限が波及している場合、同じprivilegeの
--    service_role直接ACLが存在すること。欠ける場合、applyはPUBLIC/anon ACL撤去前に停止する。
-- 5) トリガーとpolicyの結果を保存しておく。applyはこれらを変更しない。
-- 6) PUBLIC/anonの列権限がないこと。列権限がある場合はapply後に撤去しrollback用SQLへ保存する。
--
-- RLSはTRUNCATEに適用されない。ここではCRUD policyやトリガーを変更せず、
-- anon/PUBLICの直接ACLを除き、authenticatedのTRUNCATE/TRIGGER/REFERENCESだけを落とす。
-- authenticatedの会社内CRUDは従来どおりRLSに委ねる。この対策だけでmemberのCRUD権限が
-- 制限されるわけではなく、別PRで書込経路を移行してから業務別RLSを調整する。
