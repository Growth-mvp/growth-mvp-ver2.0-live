-- Read-only postcheck for migration 20261212000100.
-- Returns one result set; no row data or secret values are returned.
WITH
target_relations AS (
  SELECT unnest(ARRAY[
    'org_alignment_cases', 'org_alignment_insight_sources', 'org_alignment_insights',
    'org_alignment_requests', 'org_alignment_shared_topics',
    'org_alignment_stage_reflection_candidates'
  ])::text AS relname
),
org_relations AS (
  SELECT c.oid, c.relname, c.relkind,
    bool_or(has_table_privilege('anon', c.oid, p.privilege)) AS anon_has_privilege
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN target_relations target ON target.relname = c.relname
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                     ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(privilege)
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.oid, c.relname, c.relkind
),
org_columns AS (
  SELECT c.oid, c.relname, a.attname,
    bool_or(has_column_privilege('anon', c.oid, a.attname, p.privilege)) AS anon_has_privilege
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  JOIN target_relations target ON target.relname = c.relname
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  GROUP BY c.oid, c.relname, a.attname
),
org_sequences AS (
  SELECT c.oid, c.relname,
    bool_or(has_sequence_privilege('anon', c.oid, p.privilege)) AS anon_has_privilege
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) p(privilege)
  WHERE n.nspname = 'public' AND c.relkind = 'S'
    AND EXISTS (
      SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = t.relnamespace
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
        AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        AND tn.nspname = 'public' AND t.relname IN (SELECT relname FROM target_relations)
    )
  GROUP BY c.oid, c.relname
),
trigger_functions AS (
  SELECT p.oid, format('%I.%I(%s)', pn.nspname, p.proname,
    pg_get_function_identity_arguments(p.oid)) AS signature,
    p.proname AS function_name,
    p.pronargs AS argument_count,
    p.prorettype::regtype::text AS return_type,
    pg_get_userbyid(p.proowner) AS function_owner,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec,
    EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND t.tgfoid = p.oid) AS public_trigger_count,
    coalesce((SELECT bool_and(t.tgenabled <> 'D') FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND t.tgfoid = p.oid), false) AS triggers_enabled
  FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype
),
trigger_attachment_state AS (
  SELECT
    (SELECT count(*) FROM trigger_functions WHERE public_trigger_count > 0) AS public_connected_functions,
    (SELECT count(*) FROM trigger_functions WHERE public_trigger_count > 0 AND triggers_enabled) AS public_enabled_functions,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
        AND p.proname = 'touch_updated_at' AND p.prorettype = 'trigger'::regtype) AS touch_updated_at_connections,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
        AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
        AND p.prorettype = 'trigger'::regtype) AS private_progress_guard_connections,
    (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
        AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
        AND p.prorettype = 'trigger'::regtype AND t.tgenabled = 'O') AS private_progress_guard_enabled
),
default_acl_inventory AS (
  SELECT d.defaclrole, d.defaclobjtype,
    coalesce(n.nspname, '<global>') AS schema_name,
    pg_get_userbyid(d.defaclrole) AS creator,
    CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions' ELSE d.defaclobjtype::text END AS object_type,
    CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
    string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type) AS privileges
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE (d.defaclnamespace = 0 OR n.nspname = 'public')
    AND d.defaclrole IN (to_regrole('postgres'), to_regrole('supabase_admin'))
  GROUP BY d.defaclrole, d.defaclobjtype, d.defaclnamespace, n.nspname, a.grantee
),
report AS (
  SELECT 'org_alignment_relations'::text AS check_name,
    CASE WHEN count(*) = 6 AND count(*) FILTER (WHERE relkind <> 'r') = 0
      AND count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END AS result,
    format('relations=%s; anon_privileged=%s', count(*), count(*) FILTER (WHERE anon_has_privilege)) AS detail
  FROM org_relations
  UNION ALL
  SELECT 'org_alignment_columns',
    CASE WHEN count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END,
    format('anon_privileged_columns=%s', count(*) FILTER (WHERE anon_has_privilege))
  FROM org_columns
  UNION ALL
  SELECT 'org_alignment_sequences',
    CASE WHEN count(*) FILTER (WHERE anon_has_privilege) = 0 THEN 'PASS' ELSE 'FAIL' END,
    format('sequences=%s; anon_privileged=%s', count(*), count(*) FILTER (WHERE anon_has_privilege))
  FROM org_sequences
  UNION ALL
  SELECT 'trigger_function_execute',
    CASE WHEN count(*) = 20
      AND count(*) FILTER (WHERE function_name NOT IN (
        'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
        'set_company_id_from_strategy', 'propagate_company_change', 'guard_block_story_erase',
        'bump_strategy_data_revision', 'update_org_alignment_stage_reflection_candidates_updated_at',
        'generated_plans_guard', 'company_members_guard', 'stage4_plan_documents_guard',
        'stage4_plan_documents_audit', 'stage3_strategy_books_check_scope',
        'stage4_plan_documents_draft_guard', 'org_alignment_cases_anonymity_guard',
        'org_alignment_requests_requester_guard', 'stage5_guard_finance_actual_entries',
        'guard_ambiguous_story_answers2_empty', 'phase1_progress_logs_identity_guard',
        'guard_stage6_new_loan_draw_month'
      ) OR argument_count <> 0 OR return_type <> 'trigger' OR function_owner <> 'postgres') = 0
      AND count(*) FILTER (WHERE anon_exec OR auth_exec OR service_exec OR public_exec) = 0
      THEN 'PASS' ELSE 'FAIL' END,
    format('public_trigger_functions=%s/20; unexpected_signature_count=%s; functions_with_api_or_public_execute=%s; unconnected_public_functions=%s',
      count(*), count(*) FILTER (WHERE function_name NOT IN (
        'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
        'set_company_id_from_strategy', 'propagate_company_change', 'guard_block_story_erase',
        'bump_strategy_data_revision', 'update_org_alignment_stage_reflection_candidates_updated_at',
        'generated_plans_guard', 'company_members_guard', 'stage4_plan_documents_guard',
        'stage4_plan_documents_audit', 'stage3_strategy_books_check_scope',
        'stage4_plan_documents_draft_guard', 'org_alignment_cases_anonymity_guard',
        'org_alignment_requests_requester_guard', 'stage5_guard_finance_actual_entries',
        'guard_ambiguous_story_answers2_empty', 'phase1_progress_logs_identity_guard',
        'guard_stage6_new_loan_draw_month'
      ) OR argument_count <> 0 OR return_type <> 'trigger' OR function_owner <> 'postgres'),
      count(*) FILTER (WHERE anon_exec OR auth_exec OR service_exec OR public_exec),
      count(*) FILTER (WHERE public_trigger_count = 0))
  FROM trigger_functions
  UNION ALL
  SELECT 'trigger_attachment_state',
    CASE WHEN public_connected_functions = 19 AND public_enabled_functions = 19
      AND touch_updated_at_connections = 0 AND private_progress_guard_connections = 1
      AND private_progress_guard_enabled = 1 THEN 'PASS' ELSE 'FAIL' END,
    format('public_connected_functions=%s/19; public_enabled_functions=%s/19; touch_updated_at_connections=%s; rls_private.progress_logs_guard_identity_connections=%s; enabled=%s',
      public_connected_functions, public_enabled_functions, touch_updated_at_connections,
      private_progress_guard_connections, private_progress_guard_enabled)
  FROM trigger_attachment_state
  UNION ALL
  SELECT 'public_default_anon',
    CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
    coalesce(string_agg(creator || ' / ' || object_type || ' / ' || privileges, '; '), 'no public anon defaults')
  FROM default_acl_inventory WHERE schema_name = 'public' AND creator = 'postgres' AND grantee = 'anon'
  UNION ALL
  SELECT 'supabase_admin_public_anon_default', 'INFO',
    coalesce(string_agg(object_type || ' / ' || privileges, '; '), 'none recorded') || ' (not changed: postgres cannot alter these defaults)'
  FROM default_acl_inventory WHERE schema_name = 'public' AND creator = 'supabase_admin' AND grantee = 'anon'
  UNION ALL
  SELECT 'future_function_PUBLIC_default', 'INFO',
    coalesce(string_agg(creator || ' / ' || schema_name || ' / ' || privileges, '; '), 'none recorded') || ' (not changed by this migration; future issue)'
  FROM default_acl_inventory WHERE creator IN ('postgres', 'supabase_admin')
    AND schema_name IN ('<global>', 'public') AND object_type = 'functions' AND grantee = 'PUBLIC'
  UNION ALL
  SELECT 'rls_private_access', 'INFO',
    format('schema_exists=%s; anon_usage=%s; authenticated_usage=%s; service_role_usage=%s; pgrst.db_schemas=%s',
      (to_regnamespace('rls_private') IS NOT NULL)::text,
      coalesce(has_schema_privilege('anon', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(has_schema_privilege('authenticated', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(has_schema_privilege('service_role', 'rls_private', 'USAGE')::text, 'unknown'),
      coalesce(current_setting('pgrst.db_schemas', true), '<not exposed by SQL session; use existing PGRST106 check>'))
)
SELECT check_name, result, detail FROM report ORDER BY check_name;
