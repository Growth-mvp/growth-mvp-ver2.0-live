-- PHASE1-B/C: story_answers2 legacy ACL postcheck. Read-only; no answer bodies.
-- Compare these results with 20261207_story_answers2_acl_precheck.sql.
BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,
       p.privilege,
       has_table_privilege(r.rolname, 'public.story_answers2', p.privilege) AS effective_privilege
FROM pg_roles r
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(privilege)
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
  AND to_regclass('public.story_answers2') IS NOT NULL
ORDER BY r.rolname, p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
WHERE c.oid = to_regclass('public.story_answers2') AND c.relacl IS NOT NULL
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END, acl.privilege_type;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT a.attname AS column_name,
       CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
WHERE c.oid = to_regclass('public.story_answers2') AND a.attacl IS NOT NULL
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY a.attname, CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END, acl.privilege_type;

SELECT r.rolname AS role_name,
       a.attname AS column_name,
       p.privilege,
       has_column_privilege(r.rolname, c.oid, a.attname, p.privilege) AS effective_privilege
FROM pg_roles r CROSS JOIN pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
  AND c.oid = to_regclass('public.story_answers2')
ORDER BY r.rolname, a.attname, p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('name', policyname, 'command', cmd, 'roles', roles, 'using', qual, 'with_check', with_check) ORDER BY policyname)
                 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'story_answers2'), '[]'::jsonb) AS policies
FROM pg_class c WHERE c.oid = to_regclass('public.story_answers2');
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
WITH main_by_company AS (
  SELECT company_id,
         count(*) FILTER (WHERE answers2 IS NULL) AS null_main_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) = 0 ELSE false END) AS empty_main_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) > 0 ELSE false END) AS nonempty_main_rows
  FROM public.strategy_data GROUP BY company_id
), legacy_by_company AS (
  SELECT company_id,
         count(*) AS legacy_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) > 0 ELSE false END) AS legacy_nonempty_rows
  FROM public.story_answers2 GROUP BY company_id
)
SELECT COALESCE(sum(m.null_main_rows), 0) AS main_null_rows,
       COALESCE(sum(m.empty_main_rows), 0) AS main_empty_array_rows,
       COALESCE(sum(m.nonempty_main_rows), 0) AS main_nonempty_array_rows,
       COALESCE(sum(l.legacy_rows), 0) AS legacy_rows,
       COALESCE(sum(l.legacy_nonempty_rows), 0) AS legacy_nonempty_rows,
       count(*) FILTER (WHERE m.empty_main_rows > 0 AND l.legacy_nonempty_rows > 0) AS ambiguous_empty_main_company_count,
       count(*) FILTER (WHERE m.null_main_rows > 0 AND l.legacy_nonempty_rows > 0) AS null_main_fallback_company_count,
       (SELECT count(DISTINCT sd.company_id)
        FROM public.strategy_data sd
        WHERE CASE WHEN jsonb_typeof(sd.answers2) = 'array' THEN jsonb_array_length(sd.answers2) > 0 ELSE false END
          AND EXISTS (
            SELECT 1 FROM public.story_answers2 sa
            WHERE sa.company_id = sd.company_id
              AND CASE WHEN jsonb_typeof(sa.answers2) = 'array' THEN jsonb_array_length(sa.answers2) > 0 ELSE false END
              AND sa.answers2 IS DISTINCT FROM sd.answers2
          )) AS main_legacy_mismatch_company_count
FROM main_by_company m FULL JOIN legacy_by_company l USING (company_id);
ROLLBACK;

-- Expected after migration: anon has no table/column rights; authenticated has SELECT only;
-- service_role retains the precheck effective rights; PUBLIC/anon column ACLs are absent.
-- The ambiguous count is retained as a migration queue and the strategy_data guard is active.
