-- PHASE1-B/C: story_answers2 legacy ACL and compatibility precheck.
-- Read-only; emits ACL metadata and aggregate counts only, never answer JSON/text or company IDs.
-- Run each BEGIN..ROLLBACK block separately in Supabase SQL Editor and retain the results.

BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database_name,
       current_user AS executing_role,
       current_setting('transaction_read_only') AS transaction_read_only,
       c.oid::regclass AS target_table,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls,
       c.relacl AS raw_acl
FROM pg_class c
WHERE c.oid = to_regclass('public.story_answers2');
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,
       p.privilege,
       has_table_privilege(r.rolname, 'public.story_answers2', p.privilege) AS effective_privilege
FROM pg_roles r
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
  AND to_regclass('public.story_answers2') IS NOT NULL
ORDER BY r.rolname, p.privilege;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END AS grantee,
       acl.privilege_type,
       acl.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(c.relacl) acl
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
FROM pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) acl
LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
WHERE c.oid = to_regclass('public.story_answers2') AND a.attacl IS NOT NULL
  AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY a.attname, CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE grantee.rolname END, acl.privilege_type;
ROLLBACK;

BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS role_name,
       a.attname AS column_name,
       p.privilege,
       has_column_privilege(r.rolname, c.oid, a.attname, p.privilege) AS effective_privilege
FROM pg_roles r
CROSS JOIN pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
  AND c.oid = to_regclass('public.story_answers2')
ORDER BY r.rolname, a.attname, p.privilege;
ROLLBACK;

-- Rollback-ready GRANT statements for PUBLIC/anon/authenticated direct table and column ACLs.
BEGIN TRANSACTION READ ONLY;
WITH table_grants AS (
  SELECT format('GRANT %s ON TABLE public.story_answers2 TO %s%s;', acl.privilege_type,
           CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE format('%I', grantee.rolname) END,
           CASE WHEN acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS statement,
         acl.grantee::text AS grantee_key, acl.privilege_type AS privilege_key
  FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
  LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
  WHERE c.oid = to_regclass('public.story_answers2') AND c.relacl IS NOT NULL
    AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated'))
), column_grants AS (
  SELECT format('GRANT %s (%I) ON TABLE public.story_answers2 TO %s%s;', acl.privilege_type, a.attname,
           CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE format('%I', grantee.rolname) END,
           CASE WHEN acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS statement,
         acl.grantee::text AS grantee_key, a.attname || ':' || acl.privilege_type AS privilege_key
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN LATERAL aclexplode(a.attacl) acl
  LEFT JOIN pg_roles grantee ON grantee.oid = acl.grantee
  WHERE c.oid = to_regclass('public.story_answers2') AND a.attacl IS NOT NULL
    AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated'))
)
SELECT COALESCE(string_agg(statement, E'\n' ORDER BY grantee_key, privilege_key), '') AS restore_grants_sql
FROM (SELECT * FROM table_grants UNION ALL SELECT * FROM column_grants) grants;
ROLLBACK;

-- Answers2 compatibility counts. Aggregate-only: no company identifier or answer body is returned.
BEGIN TRANSACTION READ ONLY;
WITH main_by_company AS (
  SELECT company_id,
         count(*) AS strategy_rows,
         count(*) FILTER (WHERE answers2 IS NULL) AS null_main_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) = 0 ELSE false END) AS empty_main_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) > 0 ELSE false END) AS nonempty_main_rows
  FROM public.strategy_data GROUP BY company_id
), legacy_by_company AS (
  SELECT company_id,
         count(*) AS legacy_rows,
         count(*) FILTER (WHERE CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) > 0 ELSE false END) AS legacy_nonempty_rows,
         sum(CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) ELSE 0 END) AS legacy_answer_count
  FROM public.story_answers2 GROUP BY company_id
)
SELECT COALESCE(sum(m.strategy_rows), 0) AS strategy_rows,
       COALESCE(sum(m.null_main_rows), 0) AS main_null_rows,
       COALESCE(sum(m.empty_main_rows), 0) AS main_empty_array_rows,
       COALESCE(sum(m.nonempty_main_rows), 0) AS main_nonempty_array_rows,
       COALESCE(sum(l.legacy_rows), 0) AS legacy_rows,
       COALESCE(sum(l.legacy_nonempty_rows), 0) AS legacy_nonempty_rows,
       COALESCE(sum(l.legacy_answer_count), 0) AS legacy_answer_item_count,
       count(*) FILTER (WHERE m.empty_main_rows > 0 AND l.legacy_nonempty_rows > 0) AS ambiguous_empty_main_company_count,
       count(*) FILTER (WHERE m.null_main_rows > 0 AND l.legacy_nonempty_rows > 0) AS null_main_fallback_company_count,
       count(*) FILTER (WHERE m.nonempty_main_rows > 0 AND l.legacy_nonempty_rows > 0) AS main_and_legacy_nonempty_company_count,
       (SELECT count(DISTINCT sd.company_id)
        FROM public.strategy_data sd
        WHERE CASE WHEN jsonb_typeof(sd.answers2) = 'array' THEN jsonb_array_length(sd.answers2) > 0 ELSE false END
          AND EXISTS (
            SELECT 1 FROM public.story_answers2 sa
            WHERE sa.company_id = sd.company_id
              AND CASE WHEN jsonb_typeof(sa.answers2) = 'array' THEN jsonb_array_length(sa.answers2) > 0 ELSE false END
              AND sa.answers2 IS DISTINCT FROM sd.answers2
          )) AS main_legacy_mismatch_company_count,
       (SELECT count(DISTINCT sd.company_id)
        FROM public.strategy_data sd
        WHERE CASE WHEN jsonb_typeof(sd.answers2) = 'array' THEN jsonb_array_length(sd.answers2) > 0 ELSE false END
          AND EXISTS (
            SELECT 1 FROM public.story_answers2 sa
            WHERE sa.company_id = sd.company_id
              AND sa.answers2 = sd.answers2
          )) AS main_legacy_match_company_count
FROM main_by_company m FULL JOIN legacy_by_company l USING (company_id);
ROLLBACK;

-- Gate: preserve this baseline. Any ambiguous_empty_main_company_count is a migration queue;
-- do not treat it as intentional deletion. The trigger migration blocks answers2 edits there.
