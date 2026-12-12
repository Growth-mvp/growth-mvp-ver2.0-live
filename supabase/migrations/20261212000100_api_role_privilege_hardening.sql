-- Tighten anonymous privileges on six measured organization-alignment
-- relations and their owned sequences, remove postgres-owned public anon
-- defaults, and remove API EXECUTE from twenty measured trigger-only functions.
--
-- This migration does not change RLS policies, authenticated/service_role
-- grants on organization-alignment relations, or any row data.
BEGIN;

DO $precheck$
DECLARE
  v_public_schema oid := to_regnamespace('public');
  v_anon oid := to_regrole('anon');
  v_actual_trigger_count integer;
  v_connected_trigger_count integer;
  v_private_guard_count integer;
  v_enabled_private_guard_count integer;
  v_touch_updated_at_count integer;
  v_enabled_public_function_count integer;
  v_expected_trigger_functions text[] := ARRAY[
    'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
    'set_company_id_from_strategy', 'propagate_company_change',
    'guard_block_story_erase', 'bump_strategy_data_revision',
    'update_org_alignment_stage_reflection_candidates_updated_at',
    'generated_plans_guard', 'company_members_guard',
    'stage4_plan_documents_guard', 'stage4_plan_documents_audit',
    'stage3_strategy_books_check_scope', 'stage4_plan_documents_draft_guard',
    'org_alignment_cases_anonymity_guard', 'org_alignment_requests_requester_guard',
    'stage5_guard_finance_actual_entries', 'guard_ambiguous_story_answers2_empty',
    'phase1_progress_logs_identity_guard', 'guard_stage6_new_loan_draw_month'
  ];
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Migration requires the postgres role';
  END IF;
  IF v_public_schema IS NULL OR v_anon IS NULL
     OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Required schema or API role is missing; stop before ACL changes';
  END IF;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(ARRAY[
        'org_alignment_cases', 'org_alignment_insight_sources', 'org_alignment_insights',
        'org_alignment_requests', 'org_alignment_shared_topics',
        'org_alignment_stage_reflection_candidates'
      ]) AND c.relkind = 'r') <> 6 THEN
    RAISE EXCEPTION 'The six measured public org_alignment relations are not present; stop and compare the live schema';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(ARRAY[
        'org_alignment_cases', 'org_alignment_insight_sources', 'org_alignment_insights',
        'org_alignment_requests', 'org_alignment_shared_topics',
        'org_alignment_stage_reflection_candidates'
      ]) AND c.relowner <> current_user::regrole::oid) THEN
    RAISE EXCEPTION 'A measured public org_alignment table is not owned by postgres; stop and review';
  END IF;
  -- A schema-local REVOKE cannot undo a global default GRANT. Do not broaden
  -- the migration across every schema if one is found; require a separate review.
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclnamespace = 0 AND a.grantee = v_anon
  ) THEN
    RAISE EXCEPTION 'Global anon default ACL exists; scope and review it before applying';
  END IF;

  -- Validate the fixed 20-function inventory from pg_proc. Do not infer the
  -- ACL target set from pg_trigger: touch_updated_at() is intentionally unused.
  SELECT count(*) INTO v_actual_trigger_count
  FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype;
  IF v_actual_trigger_count <> cardinality(v_expected_trigger_functions)
     OR EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
       WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype
         AND (p.pronargs <> 0 OR NOT (p.proname = ANY(v_expected_trigger_functions)))
     ) OR EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
       WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype
         AND p.proname = ANY(v_expected_trigger_functions)
         AND p.proowner <> current_user::regrole::oid
     ) OR EXISTS (
       SELECT 1 FROM unnest(v_expected_trigger_functions) expected(name)
       WHERE (SELECT count(*) FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
         WHERE pn.nspname = 'public' AND p.proname = expected.name
           AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
           AND p.proowner = current_user::regrole::oid) <> 1
     ) THEN
    RAISE EXCEPTION 'The measured public trigger-function inventory or signature changed; stop and review before applying';
  END IF;

  -- The 19 connected public functions and the unrelated private trigger are
  -- checked separately from the 20-function ACL target set.
  SELECT count(DISTINCT p.oid) INTO v_connected_trigger_count
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
    AND p.prorettype = 'trigger'::regtype AND p.proname = ANY(v_expected_trigger_functions);
  SELECT count(*) INTO v_touch_updated_at_count
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
    AND p.proname = 'touch_updated_at' AND p.prorettype = 'trigger'::regtype;
  SELECT count(*) INTO v_private_guard_count
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
    AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
    AND p.prorettype = 'trigger'::regtype;
  SELECT count(*) INTO v_enabled_private_guard_count
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'rls_private'
    AND p.proname = 'progress_logs_guard_identity' AND p.pronargs = 0
    AND p.prorettype = 'trigger'::regtype AND t.tgenabled = 'O';
  SELECT count(DISTINCT p.oid) INTO v_enabled_public_function_count
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace tn ON tn.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND tn.nspname = 'public' AND pn.nspname = 'public'
    AND p.prorettype = 'trigger'::regtype AND p.proname = ANY(v_expected_trigger_functions)
    AND t.tgenabled <> 'D';
  IF v_connected_trigger_count <> 19 OR v_enabled_public_function_count <> 19
     OR v_touch_updated_at_count <> 0
     OR v_private_guard_count <> 1 OR v_enabled_private_guard_count <> 1 THEN
    RAISE EXCEPTION 'Measured trigger attachment state changed; stop and review before applying';
  END IF;

END
$precheck$;

CREATE TEMP TABLE _measured_org_alignment_relations ON COMMIT DROP AS
SELECT unnest(ARRAY[
  'org_alignment_cases', 'org_alignment_insight_sources', 'org_alignment_insights',
  'org_alignment_requests', 'org_alignment_shared_topics',
  'org_alignment_stage_reflection_candidates'
])::text AS relname;

-- Capture every non-internal trigger on public tables, including the one
-- attached to rls_private.progress_logs_guard_identity(). ACL edits must not
-- alter trigger definitions, attachment, or enabled state.
CREATE TEMP TABLE _trigger_state_before ON COMMIT DROP AS
SELECT t.oid, t.tgrelid, t.tgname, t.tgfoid, t.tgenabled, t.tgtype,
       t.tgargs, pg_get_triggerdef(t.oid, true) AS trigger_definition
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname = 'public';

-- Preserve authenticated and service_role effective rights on org_alignment
-- relations while removing anonymous ACLs below. This is an assertion snapshot,
-- not a data copy.
CREATE TEMP TABLE _org_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, role_name, privilege,
       has_table_privilege(role_name, c.oid, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN _measured_org_alignment_relations target ON target.relname = c.relname
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) privs(privilege)
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f');

CREATE TEMP TABLE _org_column_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, a.attnum, a.attname, role_name, privilege,
       has_column_privilege(role_name, c.oid, a.attname, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN _measured_org_alignment_relations target ON target.relname = c.relname
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) privs(privilege)
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f');

CREATE TEMP TABLE _org_sequence_acl_before ON COMMIT DROP AS
SELECT c.oid AS relation_oid, role_name, privilege,
       has_sequence_privilege(role_name, c.oid, privilege) AS had_privilege
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('authenticated'), ('service_role')) roles(role_name)
CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) privs(privilege)
WHERE n.nspname = 'public' AND c.relkind = 'S'
  AND EXISTS (
    SELECT 1 FROM pg_depend d
    JOIN pg_class owning_table ON owning_table.oid = d.refobjid
    JOIN pg_namespace owning_schema ON owning_schema.oid = owning_table.relnamespace
    WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
      AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
      AND owning_schema.nspname = 'public'
      AND owning_table.relname IN (SELECT relname FROM _measured_org_alignment_relations)
  );

DO $revoke_org_alignment$
DECLARE
  v_relation record;
  v_column record;
  v_sequence record;
BEGIN
  FOR v_relation IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS qualified_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN _measured_org_alignment_relations target ON target.relname = c.relname
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM anon', v_relation.qualified_name);
    FOR v_column IN
      SELECT a.attname, x.privilege_type
      FROM pg_attribute a
      CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid = v_relation.oid AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attacl IS NOT NULL AND x.grantee = to_regrole('anon')::oid
    LOOP
      EXECUTE format('REVOKE %s (%I) ON TABLE %s FROM anon',
        v_column.privilege_type, v_column.attname, v_relation.qualified_name);
    END LOOP;
  END LOOP;

  FOR v_sequence IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS qualified_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND EXISTS (
        SELECT 1 FROM pg_depend d
        JOIN pg_class owning_table ON owning_table.oid = d.refobjid
        JOIN pg_namespace owning_schema ON owning_schema.oid = owning_table.relnamespace
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
          AND owning_schema.nspname = 'public'
          AND owning_table.relname IN (SELECT relname FROM _measured_org_alignment_relations)
      )
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM anon', v_sequence.qualified_name);
  END LOOP;
END
$revoke_org_alignment$;

-- Trigger functions cannot be called as ordinary RPCs. Their EXECUTE ACL is not
-- needed when a table trigger fires; PostgreSQL invokes them through the trigger.
-- Only the twenty measured public-schema functions are in this allowlist.
DO $revoke_trigger_functions$
DECLARE
  v_function record;
  v_expected_trigger_functions text[] := ARRAY[
    'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
    'set_company_id_from_strategy', 'propagate_company_change',
    'guard_block_story_erase', 'bump_strategy_data_revision',
    'update_org_alignment_stage_reflection_candidates_updated_at',
    'generated_plans_guard', 'company_members_guard',
    'stage4_plan_documents_guard', 'stage4_plan_documents_audit',
    'stage3_strategy_books_check_scope', 'stage4_plan_documents_draft_guard',
    'org_alignment_cases_anonymity_guard', 'org_alignment_requests_requester_guard',
    'stage5_guard_finance_actual_entries', 'guard_ambiguous_story_answers2_empty',
    'phase1_progress_logs_identity_guard', 'guard_stage6_new_loan_draw_month'
  ];
BEGIN
  FOR v_function IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p JOIN pg_namespace function_schema ON function_schema.oid = p.pronamespace
    WHERE function_schema.nspname = 'public'
      AND p.prorettype = 'trigger'::regtype
      AND p.pronargs = 0
      AND p.proname = ANY(v_expected_trigger_functions)
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role',
      v_function.signature);
  END LOOP;
END
$revoke_trigger_functions$;

-- Remove only direct anon defaults in public for the executing postgres owner.
-- Global PUBLIC function defaults are intentionally left unchanged and deferred.
DO $revoke_defaults$
BEGIN
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
END
$revoke_defaults$;

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1 FROM _org_acl_before b
    WHERE b.had_privilege AND NOT has_table_privilege(b.role_name, b.relation_oid, b.privilege)
  ) OR EXISTS (
    SELECT 1 FROM _org_column_acl_before b
    WHERE b.had_privilege AND NOT has_column_privilege(b.role_name, b.relation_oid, b.attname, b.privilege)
  ) OR EXISTS (
    SELECT 1 FROM _org_sequence_acl_before b
    WHERE b.had_privilege AND NOT has_sequence_privilege(b.role_name, b.relation_oid, b.privilege)
  ) THEN
    RAISE EXCEPTION 'Authenticated or service_role effective rights changed; transaction rolled back';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN _measured_org_alignment_relations target ON target.relname = c.relname
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) p(privilege)
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND has_table_privilege('anon', c.oid, p.privilege)
  ) OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN _measured_org_alignment_relations target ON target.relname = c.relname
    CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(privilege)
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND has_column_privilege('anon', c.oid, a.attname, p.privilege)
  ) THEN
    RAISE EXCEPTION 'anon retains effective privileges on an org_alignment relation; inspect PUBLIC ACLs';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND EXISTS (
        SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
        JOIN pg_namespace tn ON tn.oid = t.relnamespace
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
          AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
          AND tn.nspname = 'public' AND t.relname IN (SELECT relname FROM _measured_org_alignment_relations)
      ) AND (has_sequence_privilege('anon', c.oid, 'USAGE')
          OR has_sequence_privilege('anon', c.oid, 'SELECT')
          OR has_sequence_privilege('anon', c.oid, 'UPDATE'))
  ) THEN
    RAISE EXCEPTION 'anon retains effective privileges on an org_alignment sequence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace pn ON pn.oid = p.pronamespace
    WHERE pn.nspname = 'public' AND p.prorettype = 'trigger'::regtype
      AND p.pronargs = 0 AND p.proname IN (
        'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
        'set_company_id_from_strategy', 'propagate_company_change',
        'guard_block_story_erase', 'bump_strategy_data_revision',
        'update_org_alignment_stage_reflection_candidates_updated_at',
        'generated_plans_guard', 'company_members_guard',
        'stage4_plan_documents_guard', 'stage4_plan_documents_audit',
        'stage3_strategy_books_check_scope', 'stage4_plan_documents_draft_guard',
        'org_alignment_cases_anonymity_guard', 'org_alignment_requests_requester_guard',
        'stage5_guard_finance_actual_entries', 'guard_ambiguous_story_answers2_empty',
        'phase1_progress_logs_identity_guard', 'guard_stage6_new_loan_draw_month'
      ) AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'An API role retains EXECUTE on a measured public trigger function';
  END IF;
  IF EXISTS (
    (SELECT oid, tgrelid, tgname, tgfoid, tgenabled, tgtype, tgargs, pg_get_triggerdef(oid, true)
     FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (
       SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
     )
     EXCEPT
     SELECT oid, tgrelid, tgname, tgfoid, tgenabled, tgtype, tgargs, trigger_definition FROM _trigger_state_before)
    UNION ALL
    (SELECT oid, tgrelid, tgname, tgfoid, tgenabled, tgtype, tgargs, trigger_definition FROM _trigger_state_before
     EXCEPT
     SELECT oid, tgrelid, tgname, tgfoid, tgenabled, tgtype, tgargs, pg_get_triggerdef(oid, true)
     FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (
       SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
     ))
  ) THEN
    RAISE EXCEPTION 'A public-table trigger attachment or definition changed; transaction rolled back';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclnamespace = to_regnamespace('public')
      AND d.defaclrole = to_regrole('postgres')
      AND a.grantee = to_regrole('anon')::oid
  ) THEN
    RAISE EXCEPTION 'anon default privileges remain for objects created in public';
  END IF;
END
$postcheck$;

COMMIT;
