-- STAGE4 staging function diagnostics (read only).
-- One SELECT statement returns function checks and the three restrictive RLS policy checks.
-- Function source text is never returned. Fingerprints are derived from
-- supabase/manual/20261211_stage4_staging_apply.sql.

WITH expected_functions(function_name, exact_md5, normalized_hint_md5, expected_bytes) AS (
  VALUES
    ('stage4_plan_documents_guard', 'fe093e55fca5a662e2cbcb04e647bec6', '934afbe6d6b12f57eaeda4e4972bdfeb', 2729),
    ('stage4_plan_documents_audit', '64d45838ff35a5f1c1484bdd74f4ba92', '1ef562788332c894a51bb8771e044e29', 6432)
),
actual_functions AS (
  SELECT p.proname AS function_name,
         p.prosrc,
         md5(p.prosrc) AS exact_md5,
         md5(regexp_replace(
           regexp_replace(
             replace(replace(p.prosrc, chr(13) || chr(10), chr(10)), chr(13), chr(10)),
             '--[^[:cntrl:]]*', '', 'g'
           ),
           '[[:space:]]+', '', 'g'
         )) AS normalized_hint_md5,
         octet_length(p.prosrc) AS actual_bytes,
         position(chr(13) IN p.prosrc) > 0 AS has_carriage_return
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.pronargs = 0
    AND p.proname IN ('stage4_plan_documents_guard', 'stage4_plan_documents_audit')
),
function_sources AS (
  SELECT e.function_name,
         e.exact_md5 AS expected_exact_md5,
         e.normalized_hint_md5 AS expected_normalized_hint_md5,
         e.expected_bytes,
         a.prosrc,
         a.exact_md5 AS actual_exact_md5,
         a.normalized_hint_md5 AS actual_normalized_hint_md5,
         a.actual_bytes,
         a.has_carriage_return,
         regexp_replace(lower(a.prosrc), '[[:space:]]+', '', 'g') AS compact_body
  FROM expected_functions e
  LEFT JOIN actual_functions a USING (function_name)
),
expected_policies(policyname, command_name) AS (
  VALUES
    ('phase1_plan_insert_guard', 'INSERT'),
    ('phase1_plan_update_guard', 'UPDATE'),
    ('phase1_plan_delete_guard', 'DELETE')
),
actual_policies AS (
  SELECT p.policyname,
         p.cmd AS command_name,
         p.permissive,
         p.roles,
         lower(coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) AS policy_text
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND p.tablename = 'stage4_plan_documents'
),
checks(category, target, check_name, status, detail) AS (
  SELECT 'function', f.function_name, 'existence',
         CASE WHEN f.prosrc IS NULL THEN 'FAIL' ELSE 'PASS' END,
         CASE WHEN f.prosrc IS NULL THEN 'public zero-argument function is missing'
              ELSE 'public zero-argument function exists' END
  FROM function_sources f

  UNION ALL
  SELECT 'function', f.function_name, 'exact_body_md5',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN f.actual_exact_md5 = f.expected_exact_md5 THEN 'PASS' ELSE 'FAIL' END,
         CASE WHEN f.prosrc IS NULL THEN 'source unavailable'
              ELSE 'expected_bytes=' || f.expected_bytes::text ||
                   '; actual_bytes=' || f.actual_bytes::text ||
                   '; has_CR=' || f.has_carriage_return::text END
  FROM function_sources f

  UNION ALL
  SELECT 'function', f.function_name, 'format_comment_normalized_hint',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN f.actual_normalized_hint_md5 = f.expected_normalized_hint_md5 THEN 'PASS' ELSE 'FAIL' END,
         'diagnostic hint only; comment/whitespace normalization can also affect string literal text'
  FROM function_sources f

  UNION ALL
  SELECT 'function', f.function_name, 'guard_checks_strategy_id',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('s.id=new.strategy_id' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'requires strategy_data.id to match the document strategy_id'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_guard'

  UNION ALL
  SELECT 'function', f.function_name, 'guard_checks_company_match',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('s.company_id=new.company_id' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'requires strategy company_id to match document company_id'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_guard'

  UNION ALL
  SELECT 'function', f.function_name, 'guard_checks_project_membership',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('p->>''id''=new.project_id' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'requires project_id to appear under the selected strategy departments'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_guard'

  UNION ALL
  SELECT 'function', f.function_name, 'guard_rejects_empty_draft',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('new.status=''draft''andnew.ai_draft=''{}''::jsonb' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'rejects an empty ai_draft for DRAFT status'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_guard'

  UNION ALL
  SELECT 'function', f.function_name, 'guard_enforces_version_advance',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('new.version<>old.version+1' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'requires version to advance by one for same-status updates'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_guard'

  UNION ALL
  SELECT 'function', f.function_name, 'audit_actor_uses_auth_uid_then_updated_by',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('coalesce(auth.uid(),new.updated_by)' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'uses authenticated uid first, then updated_by as fallback'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_audit'

  UNION ALL
  SELECT 'function', f.function_name, 'audit_writes_event_table',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('insertintopublic.stage4_plan_document_events' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'writes audit rows to stage4_plan_document_events'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_audit'

  UNION ALL
  SELECT 'function', f.function_name, 'audit_records_actor_user_id',
         CASE WHEN f.prosrc IS NULL THEN '未確認'
              WHEN position('actor_user_id' IN f.compact_body) > 0
               AND position('v_actor' IN f.compact_body) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'includes the computed actor in event inserts'
  FROM function_sources f
  WHERE f.function_name = 'stage4_plan_documents_audit'

  UNION ALL
  SELECT 'RLS policy', e.policyname, 'existence',
         CASE WHEN p.policyname IS NULL THEN 'FAIL' ELSE 'PASS' END,
         e.command_name
  FROM expected_policies e
  LEFT JOIN actual_policies p USING (policyname, command_name)

  UNION ALL
  SELECT 'RLS policy', e.policyname, 'restrictive_for_authenticated',
         CASE WHEN p.policyname IS NULL THEN '未確認'
              WHEN p.permissive = 'RESTRICTIVE'
               AND p.roles @> ARRAY['authenticated']::name[] THEN 'PASS' ELSE 'FAIL' END,
         e.command_name
  FROM expected_policies e
  LEFT JOIN actual_policies p USING (policyname, command_name)

  UNION ALL
  SELECT 'RLS policy', e.policyname, 'admin_manager_role_gate_markers',
         CASE WHEN p.policyname IS NULL THEN '未確認'
              WHEN position('admin' IN p.policy_text) > 0
               AND position('manager' IN p.policy_text) > 0 THEN 'PASS' ELSE 'FAIL' END,
         'checks policy expression markers only; does not return the expression'
  FROM expected_policies e
  LEFT JOIN actual_policies p USING (policyname, command_name)
)
SELECT category, target, check_name, status, detail
FROM checks
ORDER BY CASE category WHEN 'function' THEN 1 ELSE 2 END,
         target,
         check_name;
