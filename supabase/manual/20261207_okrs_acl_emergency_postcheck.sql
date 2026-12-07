-- GROWTH SHIFT PHASE1-C-1: okrs過剰ACL縮小の適用後確認
-- 読み取り専用。顧客行は参照しない。本番で実行する場合も別途承認が必要。
-- 各BEGIN〜ROLLBACKブロックを個別実行し、precheckの結果と比較する。

-- 1. authenticated / anon / service_roleの実効権限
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

-- 2. PUBLIC/anonへの明示ACLが残っていないこと、service_role/authenticatedの直接ACL
BEGIN TRANSACTION READ ONLY;
SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, '{}'::aclitem[])) AS acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
WHERE c.oid = to_regclass('public.okrs')
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY grantee, acl.privilege_type;
ROLLBACK;

-- 3. RLS/policy/triggerがprecheckから変化していないこと
BEGIN TRANSACTION READ ONLY;
SELECT jsonb_build_object(
  'rls_enabled', c.relrowsecurity,
  'force_rls', c.relforcerowsecurity,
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
    WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
  ), '[]'::jsonb)
) AS rls_and_trigger_state
FROM pg_class c
WHERE c.oid = to_regclass('public.okrs');
ROLLBACK;

-- 期待値:
-- * authenticated: SELECT/INSERT/UPDATE/DELETE=true、TRUNCATE/TRIGGER/REFERENCES=false。
-- * anon: 7種すべてfalse（別role継承のためtrueなら不合格）。
-- * service_role: 7種すべてtrueでprecheckと同じ。service_roleの直接ACLも維持。
-- * PUBLICへの明示ACLなし。policy、trigger、RLS状態はprecheckと一致。
-- * authenticated CRUDをRLSのrole/会社範囲が制限しているかはpolicy結果で別途確認する。
--   このACL変更だけではokrsのmember CRUD制限を解決しない。
