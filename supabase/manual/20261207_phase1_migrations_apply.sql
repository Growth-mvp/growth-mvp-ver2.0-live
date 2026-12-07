-- 【適用】PHASE1本番migration 3件（経営判断 2026-12-07）。Supabase SQL Editorで1回だけ実行する。
-- 適用順: 20261207000000 → 20261207000100 → 20261208000000。各本文は supabase/migrations の同名ファイルと同一（最上位のBEGIN/COMMITのみ除去して1トランザクションにまとめた）。
-- 実行前の条件: (1) Data API停止済み (2) backup-prod.ps1 の非idleセッション0 (3) 切替直前の暗号化バックアップ取得・検証済み。
-- 実行前に、20261208000000の現在の関数定義を保存すること（読み取りのみ）:
--   select pg_get_functiondef('public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb)'::regprocedure)；
-- 20261206000000 / 20261206000100 は適用済みのため再適用しない。
-- いずれかの文でエラーが出た場合、トランザクションは確定されない（commitは末尾のみ）。結果を保存して停止すること。
begin;

-- ===== 20261207000000 story_answers2_legacy_read_only =====
-- strategy_data.answers2 is now the revision-checked source of truth.
-- Keep story_answers2 readable only for rows whose main answers2 column is NULL/absent,
-- but prevent current and already-open old clients from independently changing this legacy copy.
-- This migration changes ACLs and adds a guard trigger on strategy_data.answers2.
-- It does not read or rewrite answer bodies or change existing RLS policies/triggers.

DO $guard$
DECLARE
  v_table regclass := to_regclass('public.story_answers2');
  v_privilege text;
  v_column record;
  v_service_role_oid oid;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Migration requires the postgres owner role';
  END IF;
  IF v_table IS NULL THEN
    RAISE EXCEPTION 'Required table public.story_answers2 is missing';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = v_table) <> 'postgres' THEN
    RAISE EXCEPTION 'story_answers2 owner differs from the expected postgres role';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_table) THEN
    RAISE EXCEPTION 'story_answers2 RLS must be enabled';
  END IF;
  IF to_regclass('public.strategy_data') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'strategy_data' AND column_name = 'answers2'
     ) THEN
    RAISE EXCEPTION 'Required strategy_data.answers2 source of truth is missing';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.strategy_data'::regclass) <> 'postgres' THEN
    RAISE EXCEPTION 'strategy_data owner differs from the expected postgres role';
  END IF;

  -- Keep service_role's pre-existing effective table rights unchanged.
  IF to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Required role service_role is missing';
  END IF;
  v_service_role_oid := to_regrole('service_role')::oid;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF has_table_privilege('service_role', v_table, v_privilege) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'service_role must retain % on story_answers2', v_privilege;
    END IF;
  END LOOP;

  -- PUBLIC/anon ACL removal must not take a service_role right away by inheritance.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) source_acl
    WHERE c.oid = v_table AND c.relacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(c.relacl) service_acl
        WHERE service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC/anon table ACL removal could reduce service_role rights';
  END IF;

  -- Check column rights separately； table-level REVOKE does not remove column ACLs.
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) source_acl
    WHERE c.oid = v_table AND a.attacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_column_privilege('service_role', c.oid, a.attname, source_acl.privilege_type)
      AND NOT has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM pg_attribute service_column
        CROSS JOIN LATERAL aclexplode(service_column.attacl) service_acl
        WHERE service_column.attrelid = c.oid AND service_column.attnum = a.attnum
          AND service_column.attacl IS NOT NULL
          AND service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC/anon column ACL removal could reduce service_role rights';
  END IF;

  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM PUBLIC, anon;
  REVOKE ALL PRIVILEGES ON TABLE public.story_answers2 FROM authenticated;

  -- Column-level grants can survive REVOKE of table-level privileges. Clear all direct
  -- PUBLIC/anon/authenticated column ACLs and restore authenticated SELECT below.
  FOR v_column IN
    SELECT a.attname, acl.privilege_type,
           CASE acl.grantee
             WHEN 0 THEN 'PUBLIC'
             WHEN to_regrole('anon')::oid THEN 'anon'
             ELSE 'authenticated'
           END AS grantee_name
    FROM pg_attribute a
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attacl IS NOT NULL
      AND acl.grantee IN (0, to_regrole('anon')::oid, to_regrole('authenticated')::oid)
  LOOP
    EXECUTE format('REVOKE %s (%I) ON TABLE public.story_answers2 FROM %s',
                   v_column.privilege_type, v_column.attname, v_column.grantee_name);
  END LOOP;

  GRANT SELECT ON TABLE public.story_answers2 TO authenticated;

  IF NOT has_table_privilege('authenticated', v_table, 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must retain legacy read access';
  END IF;
  FOREACH v_privilege IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF has_table_privilege('anon', v_table, v_privilege) OR has_table_privilege('authenticated', v_table, v_privilege) THEN
      RAISE EXCEPTION 'unexpected % privilege remains for anon/authenticated on story_answers2', v_privilege;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) acl
    WHERE c.oid = v_table AND c.relacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION 'unexpected PUBLIC table ACL remains on story_answers2';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE c.oid = v_table AND a.attacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION 'unexpected PUBLIC column ACL remains on story_answers2';
  END IF;
  FOR v_column IN
    SELECT a.attname
    FROM pg_attribute a
    WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_column_privilege('anon', v_table, v_column.attname, v_privilege) THEN
        RAISE EXCEPTION 'anon retains % on story_answers2 column %', v_privilege, v_column.attname;
      END IF;
      IF v_privilege <> 'SELECT' AND has_column_privilege('authenticated', v_table, v_column.attname, v_privilege) THEN
        RAISE EXCEPTION 'authenticated retains % on story_answers2 column %', v_privilege, v_column.attname;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
    IF NOT has_table_privilege('service_role', v_table, v_privilege) THEN
      RAISE EXCEPTION 'service_role lost % on story_answers2', v_privilege;
    END IF;
  END LOOP;
END;
$guard$;

-- If an empty authoritative array coexists with nonempty legacy answers, the old
-- data cannot reveal whether the empty array was intentional. Preserve both copies
-- and reject edits to that field until an explicit migration decision resolves it.
CREATE OR REPLACE FUNCTION public.guard_ambiguous_story_answers2_empty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = off
AS $function$
BEGIN
  IF OLD.answers2 = '[]'::jsonb
     AND NEW.answers2 IS DISTINCT FROM OLD.answers2
     AND EXISTS (
       SELECT 1
       FROM public.story_answers2 legacy
       WHERE legacy.company_id = OLD.company_id
         AND CASE
           WHEN jsonb_typeof(legacy.answers2) = 'array' THEN jsonb_array_length(legacy.answers2) > 0
           ELSE false
         END
     ) THEN
    RAISE EXCEPTION 'answers2 requires explicit legacy migration review'
      USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_ambiguous_story_answers2_empty() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_ambiguous_story_answers2_empty() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_ambiguous_story_answers2_empty ON public.strategy_data;
CREATE TRIGGER trg_guard_ambiguous_story_answers2_empty
BEFORE UPDATE OF answers2 ON public.strategy_data
FOR EACH ROW EXECUTE FUNCTION public.guard_ambiguous_story_answers2_empty();


-- ===== 20261207000100 business_acl_snapshot_rpc =====
-- PHASE1 P0: role-gated strategy writes and removal of legacy direct UPDATE paths.
-- The public RPCs derive the actor from auth.uid()； caller-supplied actor/client-version
-- values are never authorization evidence. Apply only after testing on isolated PostgreSQL.

DO $precheck$
BEGIN
  IF to_regclass('public.strategy_data') IS NULL
     OR to_regclass('public.company_members') IS NULL
     OR to_regclass('public.okrs') IS NULL
     OR to_regclass('public.progress_logs') IS NULL
     OR to_regclass('public.stage4_plan_documents') IS NULL
     OR to_regclass('public.story_answers2') IS NULL THEN
    RAISE EXCEPTION 'Required PHASE1 tables are missing; stop without changing privileges';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='strategy_data' AND column_name='revision')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='strategy_data' AND column_name='departments')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='company_members' AND column_name='role')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='company_members' AND column_name='user_id') THEN
    RAISE EXCEPTION 'Required PHASE1 columns are missing; stop without changing privileges';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='okrs' AND column_name='project_id')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='okrs' AND column_name='owner_user_id') THEN
    RAISE EXCEPTION 'OKR assignment columns are missing; stop without changing privileges';
  END IF;
  IF to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'service_role is missing; stop without changing privileges';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgrelid='public.strategy_data'::regclass AND t.tgname='trg_strategy_data_bump_revision'
      AND NOT t.tgisinternal AND t.tgenabled='O'
      AND (t.tgtype & 1)=1 AND (t.tgtype & 2)=2 AND (t.tgtype & 16)=16
      AND p.proname='bump_strategy_data_revision'
  ) THEN
    RAISE EXCEPTION 'enabled strategy_data revision trigger is required before applying business ACL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN ('strategy_data','okrs','stage4_plan_documents','progress_logs','story_answers2')
      AND NOT c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must be enabled on all PHASE1 business tables before applying business ACL';
  END IF;
END;
$precheck$;

-- Snapshot service_role's effective rights before removing PUBLIC/anon grants.
CREATE TEMP TABLE phase1_acl_table_before ON COMMIT DROP AS
SELECT c.oid AS table_oid, p.privilege,
       has_table_privilege('service_role', c.oid, p.privilege) AS had_privilege
FROM pg_class c
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
WHERE c.oid IN ('public.strategy_data'::regclass, 'public.okrs'::regclass,
                'public.stage4_plan_documents'::regclass, 'public.progress_logs'::regclass,
                'public.story_answers2'::regclass);
CREATE TEMP TABLE phase1_acl_column_before ON COMMIT DROP AS
SELECT c.oid AS table_oid, a.attnum, p.privilege,
       has_column_privilege('service_role', c.oid, a.attname, p.privilege) AS had_privilege
FROM pg_class c
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege)
WHERE c.oid IN ('public.strategy_data'::regclass, 'public.okrs'::regclass,
                'public.stage4_plan_documents'::regclass, 'public.progress_logs'::regclass,
                'public.story_answers2'::regclass);

CREATE SCHEMA IF NOT EXISTS rls_private;
REVOKE ALL ON SCHEMA rls_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA rls_private TO authenticated;

CREATE OR REPLACE FUNCTION rls_private.strategy_role(p_company uuid, p_actor uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT cm.role FROM public.company_members cm
  WHERE cm.company_id = p_company AND cm.user_id = p_actor
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION rls_private.strategy_role(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rls_private.strategy_role(uuid,uuid) TO authenticated;

-- Progress logs linked to an OKR are member-writable only when the member owns
-- the DB OKR or the strategy snapshot assigns its project to them.
CREATE OR REPLACE FUNCTION rls_private.progress_log_scope_allowed(p_company uuid, p_okr uuid, p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT p_okr IS NULL OR EXISTS (
    SELECT 1 FROM public.okrs o
    JOIN public.company_members m ON m.company_id=o.company_id AND m.user_id=p_actor
    WHERE o.id=p_okr AND o.company_id=p_company
      AND (m.role IN ('admin','manager') OR EXISTS (
        SELECT 1 FROM public.strategy_data s
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.departments,'[]'::jsonb)) d
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.value->'projects','[]'::jsonb)) p
        WHERE s.id=o.strategy_id AND s.company_id=o.company_id AND p.value->>'id'=o.project_id
          AND p.value->>'ownerUserId'=p_actor::text
      ) OR (o.owner_user_id=p_actor AND NOT EXISTS (
        SELECT 1 FROM public.strategy_data s
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.departments,'[]'::jsonb)) d
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.value->'projects','[]'::jsonb)) p
        WHERE s.id=o.strategy_id AND s.company_id=o.company_id AND p.value->>'id'=o.project_id
      )))
  )
$$;
REVOKE ALL ON FUNCTION rls_private.progress_log_scope_allowed(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rls_private.progress_log_scope_allowed(uuid,uuid,uuid) TO authenticated;

-- Member patch validation compares departments/projects/KRs by stable IDs. The only
-- permitted differences are assigned-project KR actual/history and progress values.
CREATE OR REPLACE FUNCTION rls_private.member_strategy_patch_allowed(
  p_company uuid, p_strategy uuid, p_actor uuid, p_old jsonb, p_new jsonb
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  d_old jsonb; d_new jsonb; p_old_row jsonb; p_new_row jsonb;
  k_old jsonb; k_new jsonb; v_dept_key text; v_project_id text; v_kr_id text;
  v_dept_match_count integer; v_project_match_count integer; v_kr_match_count integer;
  v_owner text; v_actual_changed boolean; v_progress_changed boolean; v_work_changed boolean;
  v_old_history jsonb; v_expected_history jsonb; v_actual jsonb; v_asof text;
  v_lifecycle jsonb; v_stop text; v_changed_keys integer; v_progress jsonb; v_progress_key text;
BEGIN
  IF jsonb_typeof(p_old) <> 'array' OR jsonb_typeof(p_new) <> 'array'
     OR jsonb_array_length(p_old) <> jsonb_array_length(p_new) THEN RETURN false; END IF;
  IF (SELECT jsonb_agg(CASE WHEN nullif(x->>'id','') IS NOT NULL THEN 'id:' || (x->>'id') ELSE 'name:' || coalesce(x->>'name','') END ORDER BY n)
      FROM jsonb_array_elements(p_old) WITH ORDINALITY a(x,n))
     IS DISTINCT FROM
     (SELECT jsonb_agg(CASE WHEN nullif(x->>'id','') IS NOT NULL THEN 'id:' || (x->>'id') ELSE 'name:' || coalesce(x->>'name','') END ORDER BY n)
      FROM jsonb_array_elements(p_new) WITH ORDINALITY a(x,n)) THEN RETURN false; END IF;

  FOR d_old IN SELECT value FROM jsonb_array_elements(p_old) LOOP
    v_dept_key := CASE WHEN nullif(d_old->>'id','') IS NOT NULL THEN 'id:' || (d_old->>'id') ELSE 'name:' || coalesce(d_old->>'name','') END;
    IF v_dept_key = 'name:' THEN RETURN false; END IF;
    IF (SELECT count(*) FROM jsonb_array_elements(p_old) x WHERE
        CASE WHEN nullif(d_old->>'id','') IS NOT NULL THEN x->>'id'=d_old->>'id' ELSE x->>'name'=d_old->>'name' END) <> 1 THEN RETURN false; END IF;
    SELECT count(*) INTO v_dept_match_count
      FROM jsonb_array_elements(p_new) x
      WHERE CASE WHEN nullif(d_old->>'id','') IS NOT NULL THEN x->>'id' = d_old->>'id' ELSE x->>'name' = d_old->>'name' END;
    IF v_dept_match_count <> 1 THEN RETURN false; END IF;
    SELECT x INTO d_new FROM jsonb_array_elements(p_new) x
      WHERE CASE WHEN nullif(d_old->>'id','') IS NOT NULL THEN x->>'id' = d_old->>'id' ELSE x->>'name' = d_old->>'name' END LIMIT 1;
    IF (d_old - 'projects') IS DISTINCT FROM (d_new - 'projects') THEN RETURN false; END IF;
    IF jsonb_typeof(coalesce(d_old->'projects','[]'::jsonb)) <> 'array'
       OR jsonb_typeof(coalesce(d_new->'projects','[]'::jsonb)) <> 'array'
       OR jsonb_array_length(coalesce(d_old->'projects','[]'::jsonb)) <> jsonb_array_length(coalesce(d_new->'projects','[]'::jsonb)) THEN RETURN false; END IF;
    IF (SELECT jsonb_agg(coalesce(x->>'id','') ORDER BY n) FROM jsonb_array_elements(coalesce(d_old->'projects','[]'::jsonb)) WITH ORDINALITY a(x,n))
       IS DISTINCT FROM
       (SELECT jsonb_agg(coalesce(x->>'id','') ORDER BY n) FROM jsonb_array_elements(coalesce(d_new->'projects','[]'::jsonb)) WITH ORDINALITY a(x,n)) THEN RETURN false; END IF;

    FOR p_old_row IN SELECT value FROM jsonb_array_elements(coalesce(d_old->'projects','[]'::jsonb)) LOOP
      v_project_id := nullif(p_old_row->>'id','');
      IF v_project_id IS NULL THEN RETURN false; END IF;
      IF (SELECT count(*) FROM jsonb_array_elements(coalesce(d_old->'projects','[]'::jsonb)) x WHERE x->>'id'=v_project_id) <> 1 THEN RETURN false; END IF;
      SELECT count(*) INTO v_project_match_count FROM jsonb_array_elements(coalesce(d_new->'projects','[]'::jsonb)) x WHERE x->>'id' = v_project_id;
      IF v_project_match_count <> 1 THEN RETURN false; END IF;
      SELECT x INTO p_new_row FROM jsonb_array_elements(coalesce(d_new->'projects','[]'::jsonb)) x WHERE x->>'id' = v_project_id LIMIT 1;
      IF (p_old_row - 'okrsV2' - 'executionProgress' - 'workProgressPct')
         IS DISTINCT FROM (p_new_row - 'okrsV2' - 'executionProgress' - 'workProgressPct') THEN RETURN false; END IF;

      v_owner := nullif(p_old_row->>'ownerUserId','');
      v_actual_changed := false;
      IF jsonb_typeof(coalesce(p_old_row->'okrsV2','[]'::jsonb)) <> 'array'
         OR jsonb_typeof(coalesce(p_new_row->'okrsV2','[]'::jsonb)) <> 'array'
         OR jsonb_array_length(coalesce(p_old_row->'okrsV2','[]'::jsonb)) <> jsonb_array_length(coalesce(p_new_row->'okrsV2','[]'::jsonb)) THEN RETURN false; END IF;
      IF (SELECT jsonb_agg(coalesce(x->>'id','') ORDER BY n) FROM jsonb_array_elements(coalesce(p_old_row->'okrsV2','[]'::jsonb)) WITH ORDINALITY a(x,n))
         IS DISTINCT FROM
         (SELECT jsonb_agg(coalesce(x->>'id','') ORDER BY n) FROM jsonb_array_elements(coalesce(p_new_row->'okrsV2','[]'::jsonb)) WITH ORDINALITY a(x,n)) THEN RETURN false; END IF;
      FOR k_old IN SELECT value FROM jsonb_array_elements(coalesce(p_old_row->'okrsV2','[]'::jsonb)) LOOP
        v_kr_id := nullif(k_old->>'id','');
        IF v_kr_id IS NULL THEN RETURN false; END IF;
        IF (SELECT count(*) FROM jsonb_array_elements(coalesce(p_old_row->'okrsV2','[]'::jsonb)) x WHERE x->>'id'=v_kr_id) <> 1 THEN RETURN false; END IF;
        SELECT count(*) INTO v_kr_match_count FROM jsonb_array_elements(coalesce(p_new_row->'okrsV2','[]'::jsonb)) x WHERE x->>'id' = v_kr_id;
        IF v_kr_match_count <> 1 THEN RETURN false; END IF;
        SELECT x INTO k_new FROM jsonb_array_elements(coalesce(p_new_row->'okrsV2','[]'::jsonb)) x WHERE x->>'id' = v_kr_id LIMIT 1;
        IF (k_old - 'actual' - 'actualHistory') IS DISTINCT FROM (k_new - 'actual' - 'actualHistory') THEN RETURN false; END IF;
        IF (k_old->'actual') IS DISTINCT FROM (k_new->'actual') OR (k_old->'actualHistory') IS DISTINCT FROM (k_new->'actualHistory') THEN
          v_actual_changed := true;
          v_actual := k_new->'actual';
          IF v_owner IS DISTINCT FROM p_actor::text OR jsonb_typeof(v_actual) <> 'object'
             OR k_new->'actual' IS NOT DISTINCT FROM k_old->'actual'
             OR jsonb_typeof(v_actual->'value') <> 'number'
             OR coalesce(v_actual->>'asOf','') !~ '^\d{4}-(0[1-9]|1[0-2])(-[0-3]\d)?$'
             OR coalesce(v_actual->>'recordedAt','') = ''
             OR (v_actual ? 'note' AND (jsonb_typeof(v_actual->'note') <> 'string' OR length(v_actual->>'note') > 500)) THEN RETURN false; END IF;
          v_old_history := coalesce(k_old->'actualHistory','[]'::jsonb);
          IF jsonb_typeof(v_old_history) <> 'array' THEN RETURN false; END IF;
          v_expected_history := v_old_history;
          IF k_old ? 'actual' AND k_old->'actual' <> 'null'::jsonb THEN v_expected_history := v_expected_history || jsonb_build_array(k_old->'actual'); END IF;
          IF coalesce(k_new->'actualHistory','[]'::jsonb) IS DISTINCT FROM v_expected_history THEN RETURN false; END IF;
          v_asof := left(v_actual->>'asOf',7);
          v_lifecycle := coalesce(p_old_row->'lifecycle','{}'::jsonb);
          v_stop := left(coalesce(v_lifecycle->>'stoppedAt',v_lifecycle->>'changedAt',''),7);
          IF v_lifecycle->>'status' = 'STOPPED'
             AND (v_stop !~ '^\d{4}-(0[1-9]|1[0-2])$' OR v_asof > v_stop) THEN RETURN false; END IF;
        END IF;
      END LOOP;

      v_progress_changed := coalesce(p_old_row->'executionProgress','{}'::jsonb) IS DISTINCT FROM coalesce(p_new_row->'executionProgress','{}'::jsonb);
      IF jsonb_typeof(coalesce(p_old_row->'executionProgress','{}'::jsonb)) <> 'object'
         OR jsonb_typeof(coalesce(p_new_row->'executionProgress','{}'::jsonb)) <> 'object' THEN RETURN false; END IF;
      SELECT count(*) INTO v_changed_keys FROM (
        SELECT k FROM jsonb_object_keys(coalesce(p_old_row->'executionProgress','{}'::jsonb)) AS old_keys(k)
        UNION
        SELECT k FROM jsonb_object_keys(coalesce(p_new_row->'executionProgress','{}'::jsonb)) AS new_keys(k)
      ) keys(k)
      WHERE (p_old_row->'executionProgress')->keys.k IS DISTINCT FROM (p_new_row->'executionProgress')->keys.k;
      IF v_changed_keys > 1 THEN RETURN false; END IF;
      IF v_progress_changed THEN
        IF v_owner IS DISTINCT FROM p_actor::text OR v_changed_keys <> 1 THEN RETURN false; END IF;
        SELECT k INTO v_progress_key FROM (
          SELECT k FROM jsonb_object_keys(coalesce(p_old_row->'executionProgress','{}'::jsonb)) AS old_keys(k)
          UNION
          SELECT k FROM jsonb_object_keys(coalesce(p_new_row->'executionProgress','{}'::jsonb)) AS new_keys(k)
        ) keys(k)
        WHERE (p_old_row->'executionProgress')->keys.k IS DISTINCT FROM (p_new_row->'executionProgress')->keys.k LIMIT 1;
        IF NOT (coalesce(p_new_row->'executionProgress','{}'::jsonb) ? v_progress_key) THEN RETURN false; END IF;
        v_progress := (p_new_row->'executionProgress')->v_progress_key;
        IF jsonb_typeof(v_progress) <> 'object'
           OR coalesce(v_progress->>'status','') NOT IN ('NOT_STARTED','IN_PROGRESS','DONE')
           OR length(coalesce(v_progress->>'result','')) > 500
           OR length(coalesce(v_progress->>'issue','')) > 500
           OR length(coalesce(v_progress->>'nextAction','')) > 500
           OR coalesce(v_progress->>'updatedBy','') <> p_actor::text
           OR jsonb_typeof(coalesce(v_progress->'krIds','[]'::jsonb)) <> 'array' THEN RETURN false; END IF;
      END IF;

      v_work_changed := (p_old_row->'workProgressPct') IS DISTINCT FROM (p_new_row->'workProgressPct');
      IF v_work_changed AND (v_owner IS DISTINCT FROM p_actor::text
         OR jsonb_typeof(p_new_row->'workProgressPct') <> 'number'
         OR (p_new_row->>'workProgressPct')::numeric < 0 OR (p_new_row->>'workProgressPct')::numeric > 100) THEN RETURN false; END IF;

      IF v_actual_changed OR v_progress_changed OR v_work_changed THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.stage4_plan_documents pd
          WHERE pd.company_id = p_company AND pd.strategy_id = p_strategy
            AND pd.project_id = v_project_id AND pd.started IS TRUE
        ) THEN RETURN false; END IF;
      END IF;
    END LOOP;
  END LOOP;

  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION rls_private.member_strategy_patch_allowed(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated;

-- Full snapshot RPC: authenticated manager/admin only； mandatory revision CAS and row lock.
CREATE OR REPLACE FUNCTION public.save_strategy_data_snapshot(
  p_company_id uuid, p_strategy_id uuid, p_expected_revision integer, p_row jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, auth, rls_private
SET row_security = off
AS $$
DECLARE v_actor uuid := auth.uid(); v_role text; v_row public.strategy_data%rowtype;
        v_payload jsonb; v_columns text; v_result jsonb; v_bad text;
BEGIN
  IF v_actor IS NULL OR p_expected_revision IS NULL OR p_row IS NULL OR jsonb_typeof(p_row) <> 'object' THEN
    RAISE EXCEPTION 'save_protocol_required' USING ERRCODE = 'PT409';
  END IF;
  v_role := rls_private.strategy_role(p_company_id, v_actor);
  IF v_role IS NULL THEN RAISE EXCEPTION 'company_membership_required' USING ERRCODE = '42501'; END IF;
  IF v_role NOT IN ('admin','manager') THEN RAISE EXCEPTION 'strategy_write_role_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_row FROM public.strategy_data s
    WHERE s.id = p_strategy_id AND s.company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'strategy_row_not_found' USING ERRCODE = '42501'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'strategy_revision_changed' USING ERRCODE = 'PT409'; END IF;
  IF p_row ? 'id' AND (p_row->>'id')::uuid IS DISTINCT FROM p_strategy_id THEN RAISE EXCEPTION 'strategy_id_immutable' USING ERRCODE = '42501'; END IF;
  IF p_row ? 'company_id' AND (p_row->>'company_id')::uuid IS DISTINCT FROM p_company_id THEN RAISE EXCEPTION 'company_id_immutable' USING ERRCODE = '42501'; END IF;
  IF p_row ? 'revision' AND (p_row->>'revision')::integer IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'revision_is_server_managed' USING ERRCODE = '42501'; END IF;
  SELECT string_agg(k, ', ') INTO v_bad
    FROM jsonb_object_keys(p_row) k
    WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid='public.strategy_data'::regclass AND a.attname=k AND a.attnum>0 AND NOT a.attisdropped)
      AND k NOT IN ('id','company_id','revision','user_id','updated_by','updated_at','created_at');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'unknown strategy fields: %', v_bad USING ERRCODE = 'PT409'; END IF;
  SELECT string_agg(format('%I = (jsonb_populate_record(NULL::public.strategy_data, $1)).%I', a.attname, a.attname), ', ' ORDER BY a.attnum)
    INTO v_columns
    FROM pg_attribute a
    WHERE a.attrelid='public.strategy_data'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND p_row ? a.attname
      AND a.attname NOT IN ('id','company_id','revision','user_id','updated_by','updated_at','created_at');
  IF v_columns IS NULL THEN RAISE EXCEPTION 'empty_strategy_write' USING ERRCODE = 'PT409'; END IF;
  EXECUTE 'UPDATE public.strategy_data SET ' || v_columns || ', user_id=$2, updated_by=$2, updated_at=clock_timestamp() WHERE id=$3 AND company_id=$4 RETURNING to_jsonb(strategy_data)'
    INTO v_result USING p_row, v_actor, p_strategy_id, p_company_id;
  RETURN v_result;
END;
$$;
ALTER FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) TO authenticated;

-- Stage 5 partial snapshot RPC. Managers/admins can perform scoped partial departments writes；
-- members are restricted to their own assigned project's actual/progress fields by the helper.
CREATE OR REPLACE FUNCTION public.save_strategy_departments_snapshot(
  p_company_id uuid, p_strategy_id uuid, p_expected_revision integer, p_departments jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, auth, rls_private
SET row_security = off
AS $$
DECLARE v_actor uuid := auth.uid(); v_role text; v_row public.strategy_data%rowtype; v_result jsonb;
BEGIN
  IF v_actor IS NULL OR p_expected_revision IS NULL OR jsonb_typeof(p_departments) <> 'array' THEN
    RAISE EXCEPTION 'save_protocol_required' USING ERRCODE = 'PT409';
  END IF;
  v_role := rls_private.strategy_role(p_company_id, v_actor);
  IF v_role IS NULL THEN RAISE EXCEPTION 'company_membership_required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_row FROM public.strategy_data s
    WHERE s.id = p_strategy_id AND s.company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'strategy_row_not_found' USING ERRCODE = '42501'; END IF;
  IF v_row.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'strategy_revision_changed' USING ERRCODE = 'PT409'; END IF;
  IF v_role = 'member' AND NOT rls_private.member_strategy_patch_allowed(p_company_id, p_strategy_id, v_actor, v_row.departments, p_departments) THEN
    RAISE EXCEPTION 'member_strategy_patch_forbidden' USING ERRCODE = '42501';
  ELSIF v_role NOT IN ('member','manager','admin') THEN
    RAISE EXCEPTION 'strategy_write_role_required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.strategy_data s SET departments=p_departments, updated_by=v_actor, updated_at=clock_timestamp()
    WHERE s.id=p_strategy_id AND s.company_id=p_company_id
    RETURNING to_jsonb(s) INTO v_result;
  RETURN v_result;
END;
$$;
ALTER FUNCTION public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_strategy_departments_snapshot(uuid,uuid,integer,jsonb) TO authenticated;

-- Direct authenticated UPDATE is disabled, including any inherited/column-level grants.
-- Existing manager/admin full saves use save_strategy_data_snapshot； member Stage 5 writes
-- use save_strategy_departments_snapshot. Service-role grants are intentionally preserved.
REVOKE UPDATE ON TABLE public.strategy_data FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.strategy_data, public.okrs, public.stage4_plan_documents, public.progress_logs FROM PUBLIC, anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.strategy_data, public.okrs, public.stage4_plan_documents, public.progress_logs FROM PUBLIC, anon, authenticated;
DO $columns$
DECLARE c record; grantee text;
BEGIN
  FOR c IN SELECT cl.oid AS table_oid, cl.relname, a.attname
    FROM pg_class cl JOIN pg_namespace ns ON ns.oid=cl.relnamespace
    JOIN pg_attribute a ON a.attrelid=cl.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE ns.nspname='public' AND cl.relname IN ('strategy_data','okrs','stage4_plan_documents','progress_logs') LOOP
    FOREACH grantee IN ARRAY ARRAY['PUBLIC','anon','authenticated'] LOOP
      IF c.relname='strategy_data' THEN
        EXECUTE format('REVOKE UPDATE (%I) ON TABLE public.%I FROM %s', c.attname,c.relname,grantee);
      ELSIF grantee IN ('PUBLIC','anon') THEN
        EXECUTE format('REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I), REFERENCES (%1$I) ON TABLE public.%2$I FROM %3$s', c.attname,c.relname,grantee);
      END IF;
    END LOOP;
  END LOOP;
END;
$columns$;
DO $strategy_acl_check$
BEGIN
  IF has_table_privilege('authenticated','public.strategy_data','UPDATE')
     OR has_table_privilege('anon','public.strategy_data','UPDATE') THEN
    RAISE EXCEPTION 'direct strategy_data UPDATE remains effective after revocation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated','anon']) r(role_name)
    CROSS JOIN unnest(ARRAY['public.strategy_data','public.okrs','public.stage4_plan_documents','public.progress_logs']) t(table_name)
    CROSS JOIN unnest(ARRAY['TRUNCATE','TRIGGER','REFERENCES']) p(privilege)
    WHERE has_table_privilege(r.role_name,t.table_name,p.privilege)
  ) THEN
    RAISE EXCEPTION 'unsafe truncate, trigger, or references privilege remains';
  END IF;
  IF has_table_privilege('anon','public.okrs','SELECT') OR has_table_privilege('anon','public.stage4_plan_documents','SELECT')
     OR has_table_privilege('anon','public.progress_logs','SELECT') THEN
    RAISE EXCEPTION 'anonymous read privilege remains on business data';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid='public.strategy_data'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('authenticated','public.strategy_data',a.attname,'UPDATE')
        OR has_column_privilege('anon','public.strategy_data',a.attname,'UPDATE'))
  ) THEN
    RAISE EXCEPTION 'direct column UPDATE remains effective on strategy_data';
  END IF;
END;
$strategy_acl_check$;

-- Drop the additive member-wide UPDATE policy introduced for final_story_conclusion；
-- all authenticated UPDATEs are now routed through the two auth-checked RPCs above.
DROP POLICY IF EXISTS strategy_data_conclusion_update ON public.strategy_data;

-- Keep row creation limited to the roles that can administer the company plan,
-- and preserve the established admin-only whole-row deletion rule.
DROP POLICY IF EXISTS phase1_strategy_insert_guard ON public.strategy_data;
DROP POLICY IF EXISTS phase1_strategy_delete_guard ON public.strategy_data;
CREATE POLICY phase1_strategy_insert_guard ON public.strategy_data AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=strategy_data.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')));
CREATE POLICY phase1_strategy_delete_guard ON public.strategy_data AS RESTRICTIVE FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=strategy_data.company_id AND m.user_id=auth.uid() AND m.role='admin'));

-- Add restrictive policies so an unknown permissive policy cannot broaden OKR writes.
DROP POLICY IF EXISTS phase1_okrs_member_insert_guard ON public.okrs;
DROP POLICY IF EXISTS phase1_okrs_member_update_guard ON public.okrs;
DROP POLICY IF EXISTS phase1_okrs_member_delete_guard ON public.okrs;
-- 一般社員は、自分が担当者として登録されている施策（strategy snapshot の ownerUserId）のOKR行だけを作成・更新できる。
CREATE OR REPLACE FUNCTION rls_private.member_owns_project_okr(p_company uuid, p_strategy uuid, p_project text, p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT p_project IS NOT NULL AND p_actor IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.company_id = p_company AND m.user_id = p_actor AND m.role = 'member'
  ) AND EXISTS (
    SELECT 1 FROM public.strategy_data s
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.departments,'[]'::jsonb)) d
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(d.value->'projects','[]'::jsonb)) p
    WHERE s.id = p_strategy AND s.company_id = p_company
      AND p.value->>'id' = p_project AND p.value->>'ownerUserId' = p_actor::text
  )
$$;
REVOKE ALL ON FUNCTION rls_private.member_owns_project_okr(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rls_private.member_owns_project_okr(uuid,uuid,text,uuid) TO authenticated;
CREATE POLICY phase1_okrs_member_insert_guard ON public.okrs AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=okrs.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager'))
    OR rls_private.member_owns_project_okr(okrs.company_id, okrs.strategy_id, okrs.project_id, auth.uid())
  );
CREATE POLICY phase1_okrs_member_update_guard ON public.okrs AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=okrs.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager'))
    OR rls_private.member_owns_project_okr(okrs.company_id, okrs.strategy_id, okrs.project_id, auth.uid())
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=okrs.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager'))
    OR rls_private.member_owns_project_okr(okrs.company_id, okrs.strategy_id, okrs.project_id, auth.uid())
  );
CREATE POLICY phase1_okrs_member_delete_guard ON public.okrs AS RESTRICTIVE FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=okrs.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')));

-- Official plans are writable only by managers/admins. Existing generation, adoption,
-- audit, immutable-draft, and lifecycle triggers remain installed and unchanged.
DROP POLICY IF EXISTS phase1_plan_insert_guard ON public.stage4_plan_documents;
DROP POLICY IF EXISTS phase1_plan_update_guard ON public.stage4_plan_documents;
DROP POLICY IF EXISTS phase1_plan_delete_guard ON public.stage4_plan_documents;
CREATE POLICY phase1_plan_insert_guard ON public.stage4_plan_documents AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=stage4_plan_documents.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')));
CREATE POLICY phase1_plan_update_guard ON public.stage4_plan_documents AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=stage4_plan_documents.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=stage4_plan_documents.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')));
CREATE POLICY phase1_plan_delete_guard ON public.stage4_plan_documents AS RESTRICTIVE FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=stage4_plan_documents.company_id AND m.user_id=auth.uid() AND m.role IN ('admin','manager')));

-- Preserve the legacy answers2 read path while making its direct writes impossible even
-- if the preceding compatibility migration was not installed yet.
REVOKE ALL ON TABLE public.story_answers2 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.story_answers2 TO authenticated;
DO $answers_cols$
DECLARE c record; grantee text;
BEGIN
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='public.story_answers2'::regclass AND attnum>0 AND NOT attisdropped LOOP
    FOREACH grantee IN ARRAY ARRAY['PUBLIC','anon','authenticated'] LOOP
      EXECUTE format('REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I), REFERENCES (%1$I) ON TABLE public.story_answers2 FROM %2$s', c.attname,grantee);
    END LOOP;
  END LOOP;
END;
$answers_cols$;
DO $answers_acl_check$
BEGIN
  IF has_table_privilege('anon','public.story_answers2','SELECT')
     OR has_table_privilege('authenticated','public.story_answers2','INSERT')
     OR has_table_privilege('authenticated','public.story_answers2','UPDATE')
     OR has_table_privilege('authenticated','public.story_answers2','DELETE') THEN
    RAISE EXCEPTION 'unexpected effective story_answers2 write/read privilege remains';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid='public.story_answers2'::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND (has_column_privilege('anon','public.story_answers2',a.attname,'SELECT')
        OR has_column_privilege('authenticated','public.story_answers2',a.attname,'INSERT')
        OR has_column_privilege('authenticated','public.story_answers2',a.attname,'UPDATE'))) THEN
    RAISE EXCEPTION 'unexpected story_answers2 column privilege remains';
  END IF;
END;
$answers_acl_check$;

-- Restrict progress-log write policies even if an older permissive company-wide policy remains.
CREATE OR REPLACE FUNCTION public.phase1_progress_logs_identity_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'progress_logs identity fields are immutable' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.phase1_progress_logs_identity_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS phase1_progress_logs_identity_guard ON public.progress_logs;
CREATE TRIGGER phase1_progress_logs_identity_guard BEFORE UPDATE ON public.progress_logs
FOR EACH ROW EXECUTE FUNCTION public.phase1_progress_logs_identity_guard();

DROP POLICY IF EXISTS phase1_progress_insert_guard ON public.progress_logs;
DROP POLICY IF EXISTS phase1_progress_update_guard ON public.progress_logs;
DROP POLICY IF EXISTS phase1_progress_delete_guard ON public.progress_logs;
CREATE POLICY phase1_progress_insert_guard ON public.progress_logs AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );
CREATE POLICY phase1_progress_update_guard ON public.progress_logs AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  )
  WITH CHECK (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND rls_private.progress_log_scope_allowed(progress_logs.company_id,progress_logs.okr_id,auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );
CREATE POLICY phase1_progress_delete_guard ON public.progress_logs AS RESTRICTIVE FOR DELETE TO authenticated
  USING (
    user_id=auth.uid()
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid())
    AND (coalesce(content,'') !~ '^(__META__:[^\n]*\n)?\[FB\]' OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id=progress_logs.company_id AND m.user_id=auth.uid() AND m.role='admin'))
  );

DO $service_acl_check$
BEGIN
  IF EXISTS (
    SELECT 1 FROM phase1_acl_table_before b
    WHERE has_table_privilege('service_role', b.table_oid, b.privilege) IS DISTINCT FROM b.had_privilege
  ) OR EXISTS (
    SELECT 1 FROM phase1_acl_column_before b
    JOIN pg_attribute a ON a.attrelid=b.table_oid AND a.attnum=b.attnum
    WHERE has_column_privilege('service_role', b.table_oid, a.attname, b.privilege) IS DISTINCT FROM b.had_privilege
  ) THEN
    RAISE EXCEPTION 'service_role effective table/column ACL changed unexpectedly';
  END IF;
END;
$service_acl_check$;


-- ===== 20261208000000 stage4_use_draft_writer_roles =====
-- 計画書の差し替え（stage4_use_draft）は管理職・管理者のみに限定する。
-- 一般社員は計画書を編集できない方針（API・UI・DB を揃える）。SECURITY DEFINER のため、関数側の役割条件が必要。
-- 関数の定義以外は変更しない。適用前に本番の現在の関数定義を保存しておくこと。
create or replace function public.stage4_use_draft(
  p_company_id uuid,
  p_strategy_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_ai_draft jsonb,
  p_user_edits jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.stage4_plan_documents%rowtype;
  v_updated public.stage4_plan_documents%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('status', 'DENIED');
  end if;
  if not exists (
    select 1 from public.company_members cm
    where cm.company_id = p_company_id
      and cm.user_id = v_uid
      and cm.role in ('admin', 'manager')
  ) then
    return jsonb_build_object('status', 'DENIED');
  end if;

  if p_ai_draft is null or jsonb_typeof(p_ai_draft) <> 'object' or p_ai_draft = '{}'::jsonb
     or p_user_edits is null or jsonb_typeof(p_user_edits) <> 'object' then
    return jsonb_build_object('status', 'INVALID');
  end if;

  if not exists (
    select 1
    from public.strategy_data s,
         jsonb_array_elements(coalesce(s.departments, '[]'::jsonb)) d,
         jsonb_array_elements(coalesce(d -> 'projects', '[]'::jsonb)) p
    where s.id = p_strategy_id
      and s.company_id = p_company_id
      and p ->> 'id' = p_project_id
  ) then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;

  select * into v_row
  from public.stage4_plan_documents d
  where d.company_id = p_company_id
    and d.strategy_id = p_strategy_id
    and d.project_id = p_project_id
  for update;
  if not found then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;
  if v_row.status <> 'DRAFT' or v_row.started then
    return jsonb_build_object('status', 'NOT_READY');
  end if;
  if v_row.version <> p_expected_version then
    return jsonb_build_object('status', 'CONFLICT', 'version', v_row.version);
  end if;

  if exists (
    select 1
    from jsonb_each(p_user_edits) n
    where not (v_row.user_edits ? n.key)
       or v_row.user_edits -> n.key <> n.value
  ) then
    return jsonb_build_object('status', 'INVALID');
  end if;

  update public.stage4_plan_documents d
  set ai_draft = p_ai_draft,
      user_edits = p_user_edits,
      version = d.version + 1,
      updated_by = v_uid
  where d.id = v_row.id
    and d.version = p_expected_version
  returning * into v_updated;
  if not found then
    return jsonb_build_object('status', 'CONFLICT');
  end if;
  return jsonb_build_object('status', 'REPLACED', 'row', to_jsonb(v_updated));
end;
$$;

revoke all on function public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb) from public;
grant execute on function public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb) to authenticated;

do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    insert into supabase_migrations.schema_migrations (version, name)
    values
      ('20261207000000', 'story_answers2_legacy_read_only'),
      ('20261207000100', 'business_acl_snapshot_rpc'),
      ('20261208000000', 'stage4_use_draft_writer_roles')
    on conflict do nothing;
  end if;
end
$$;

commit;
