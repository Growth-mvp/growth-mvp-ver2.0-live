import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261212000100_api_role_privilege_hardening.sql'), 'utf8');
const PRECHECK = fs.readFileSync(path.join(__dirname, '../manual/20261212_api_role_acl_precheck.sql'), 'utf8');
const POSTCHECK = fs.readFileSync(path.join(__dirname, '../manual/20261212_api_role_acl_postcheck.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const MEASURED_TRIGGER_FUNCTIONS = [
  'set_updated_at', 'touch_updated_at', 'forbid_delete_companies',
  'set_company_id_from_strategy', 'propagate_company_change', 'guard_block_story_erase',
  'bump_strategy_data_revision', 'update_org_alignment_stage_reflection_candidates_updated_at',
  'generated_plans_guard', 'company_members_guard', 'stage4_plan_documents_guard',
  'stage4_plan_documents_audit', 'stage3_strategy_books_check_scope',
  'stage4_plan_documents_draft_guard', 'org_alignment_cases_anonymity_guard',
  'org_alignment_requests_requester_guard', 'stage5_guard_finance_actual_entries',
  'guard_ambiguous_story_answers2_empty', 'phase1_progress_logs_identity_guard',
  'guard_stage6_new_loan_draw_month',
];

describeDb('API role privilege hardening', () => {
  let db: PGliteType;

  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon nologin;
      CREATE ROLE authenticated nologin;
      CREATE ROLE service_role nologin bypassrls;
      CREATE ROLE supabase_admin nologin;
      GRANT CREATE ON SCHEMA public TO supabase_admin;

      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      CREATE TABLE public.company_members (company_id integer, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        (1, '10000000-0000-4000-8000-000000000001', 'member'),
        (2, '20000000-0000-4000-8000-000000000002', 'admin');
      GRANT SELECT ON public.company_members TO authenticated;
      CREATE TABLE public.org_alignment_cases (id integer PRIMARY KEY, company_id integer, created_by uuid, body text, private_value text);
      INSERT INTO public.org_alignment_cases VALUES
        (1, 1, '10000000-0000-4000-8000-000000000001', 'company-a', 'private-a'),
        (2, 2, '20000000-0000-4000-8000-000000000002', 'company-b', 'private-b');
      ALTER TABLE public.org_alignment_cases ENABLE ROW LEVEL SECURITY;
      CREATE POLICY members_can_read_cases ON public.org_alignment_cases FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = org_alignment_cases.company_id AND m.user_id = auth.uid()));
      CREATE POLICY members_can_update_cases ON public.org_alignment_cases FOR UPDATE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = org_alignment_cases.company_id AND m.user_id = auth.uid()))
        WITH CHECK (EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = org_alignment_cases.company_id AND m.user_id = auth.uid()));
      GRANT ALL ON public.org_alignment_cases TO anon, authenticated, service_role;
      GRANT SELECT (private_value) ON public.org_alignment_cases TO anon;

      CREATE SEQUENCE public.org_alignment_cases_id_seq;
      ALTER SEQUENCE public.org_alignment_cases_id_seq OWNED BY public.org_alignment_cases.id;
      GRANT ALL ON SEQUENCE public.org_alignment_cases_id_seq TO anon, authenticated, service_role;
      CREATE TABLE public.unrelated_public_table (id integer);
      GRANT SELECT ON public.unrelated_public_table TO anon;
      CREATE TABLE public.org_alignment_insight_sources (id integer);
      CREATE TABLE public.org_alignment_insights (id integer);
      CREATE TABLE public.org_alignment_requests (id integer);
      CREATE TABLE public.org_alignment_shared_topics (id integer);
      CREATE TABLE public.org_alignment_stage_reflection_candidates (id integer);
      GRANT ALL ON public.org_alignment_insight_sources, public.org_alignment_insights,
        public.org_alignment_requests, public.org_alignment_shared_topics,
        public.org_alignment_stage_reflection_candidates TO anon, authenticated, service_role;

      CREATE FUNCTION public.org_alignment_cases_anonymity_guard()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.body := NEW.body || ':triggered'; RETURN NEW; END $$;
      GRANT EXECUTE ON FUNCTION public.org_alignment_cases_anonymity_guard() TO PUBLIC, anon, authenticated, service_role;
      CREATE TRIGGER org_alignment_cases_anonymity_guard BEFORE UPDATE ON public.org_alignment_cases
        FOR EACH ROW EXECUTE FUNCTION public.org_alignment_cases_anonymity_guard();

      CREATE FUNCTION public.org_alignment_service_rpc()
      RETURNS text LANGUAGE sql AS $$ SELECT 'ok'::text $$;
      REVOKE ALL ON FUNCTION public.org_alignment_service_rpc() FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.org_alignment_service_rpc() TO service_role;

      CREATE SCHEMA rls_private;
      GRANT USAGE ON SCHEMA rls_private TO authenticated;
      CREATE FUNCTION rls_private.role_probe(p_actor uuid)
      RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT p_actor::text $$;
      REVOKE ALL ON FUNCTION rls_private.role_probe(uuid) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION rls_private.role_probe(uuid) TO authenticated;
      CREATE FUNCTION rls_private.progress_logs_guard_identity()
      RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      REVOKE ALL ON FUNCTION rls_private.progress_logs_guard_identity() FROM PUBLIC, anon, authenticated, service_role;
      CREATE TRIGGER progress_logs_guard_identity BEFORE UPDATE ON public.org_alignment_cases
        FOR EACH ROW EXECUTE FUNCTION rls_private.progress_logs_guard_identity();
      CREATE TEMP TABLE _progress_logs_guard_acl_before AS
        SELECT oid, proacl FROM pg_proc WHERE oid = 'rls_private.progress_logs_guard_identity()'::regprocedure;

      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    `);

    for (const functionName of MEASURED_TRIGGER_FUNCTIONS.filter((name) => name !== 'org_alignment_cases_anonymity_guard')) {
      await db.exec(`
        CREATE FUNCTION public.${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
        GRANT EXECUTE ON FUNCTION public.${functionName}() TO PUBLIC, anon, authenticated, service_role;
        ${functionName === 'touch_updated_at' ? '' : `CREATE TRIGGER ${functionName} BEFORE UPDATE ON public.org_alignment_cases
          FOR EACH ROW EXECUTE FUNCTION public.${functionName}();`}
      `);
    }

    await db.exec(MIGRATION);
  }, 120_000);

  afterAll(async () => { await db.close(); });

  it('removes anon effective access from org_alignment tables and preserves logged-in and service-role access', async () => {
    const principal = await db.query<{ rolsuper: boolean; admin_member: boolean; supabase_admin_owned_public_objects: number }>(`
      SELECT r.rolsuper, EXISTS (SELECT 1 FROM pg_auth_members m
        WHERE m.member = 'postgres'::regrole::oid AND m.roleid = 'supabase_admin'::regrole::oid) AS admin_member,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relowner = 'supabase_admin'::regrole::oid) AS supabase_admin_owned_public_objects
      FROM pg_roles r WHERE r.rolname = 'postgres'
    `);
    expect(principal.rows[0]).toEqual({ rolsuper: true, admin_member: false, supabase_admin_owned_public_objects: 0 });

    const privileges = await db.query<{ anon_select: boolean; auth_select: boolean; service_select: boolean; unrelated_anon_select: boolean }>(`
      SELECT has_table_privilege('anon', 'public.org_alignment_cases', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'public.org_alignment_cases', 'SELECT') AS auth_select,
        has_table_privilege('service_role', 'public.org_alignment_cases', 'SELECT') AS service_select,
        has_table_privilege('anon', 'public.unrelated_public_table', 'SELECT') AS unrelated_anon_select
    `);
    expect(privileges.rows[0]).toEqual({
      anon_select: false, auth_select: true, service_select: true, unrelated_anon_select: true,
    });
    const remainingAnon = await db.query<{ remaining: number }>(`
      SELECT count(*)::int AS remaining FROM unnest(ARRAY[
        'org_alignment_cases', 'org_alignment_insight_sources', 'org_alignment_insights',
        'org_alignment_requests', 'org_alignment_shared_topics', 'org_alignment_stage_reflection_candidates'
      ]) AS t(name)
      WHERE has_table_privilege('anon', ('public.' || name)::regclass, 'SELECT')
        OR has_table_privilege('anon', ('public.' || name)::regclass, 'INSERT')
        OR has_table_privilege('anon', ('public.' || name)::regclass, 'UPDATE')
        OR has_table_privilege('anon', ('public.' || name)::regclass, 'DELETE')
        OR has_table_privilege('anon', ('public.' || name)::regclass, 'MAINTAIN')
    `);
    expect(remainingAnon.rows[0].remaining).toBe(0);
    await expect(db.exec(`SET ROLE anon; SELECT * FROM public.org_alignment_cases;`)).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', false);`);
    const authenticatedRows = await db.query<{ id: number }>(`SELECT id FROM public.org_alignment_cases ORDER BY id`);
    expect(authenticatedRows.rows).toEqual([{ id: 1 }]);
    const updateOtherCompany = await db.query(`UPDATE public.org_alignment_cases SET body = 'tampered' WHERE id = 2 RETURNING id`);
    expect(updateOtherCompany.rows).toEqual([]);
    const updateOwnCompany = await db.query(`UPDATE public.org_alignment_cases SET body = 'company-a-updated' WHERE id = 1 RETURNING id`);
    expect(updateOwnCompany.rows).toEqual([{ id: 1 }]);
    await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000002', false); SET ROLE authenticated`);
    const companyBRows = await db.query<{ id: number }>(`SELECT id FROM public.org_alignment_cases ORDER BY id`);
    expect(companyBRows.rows).toEqual([{ id: 2 }]);
    const updateCompanyB = await db.query(`UPDATE public.org_alignment_cases SET body = 'company-b-updated' WHERE id = 2 RETURNING id`);
    expect(updateCompanyB.rows).toEqual([{ id: 2 }]);
    await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.sub\', \'\', false)');
    await db.exec(`SET ROLE service_role; SELECT * FROM public.org_alignment_cases; RESET ROLE`);
  });

  it('clears postgres-owned public anon defaults while preserving supabase_admin and PUBLIC defaults', async () => {
    const current = await db.query<{ anon_column: boolean; anon_sequence: boolean }>(`
      SELECT has_column_privilege('anon', 'public.org_alignment_cases', 'private_value', 'SELECT') AS anon_column,
        has_sequence_privilege('anon', 'public.org_alignment_cases_id_seq', 'USAGE') AS anon_sequence
    `);
    expect(current.rows[0]).toEqual({ anon_column: false, anon_sequence: false });

    await db.exec(`
      CREATE TABLE public.future_org_alignment_table (id integer);
      CREATE SEQUENCE public.future_org_alignment_seq;
      CREATE FUNCTION public.future_org_alignment_function() RETURNS text LANGUAGE sql AS $$ SELECT 'ok'::text $$;
    `);
    const future = await db.query<{ anon_table: boolean; anon_sequence: boolean; anon_execute: boolean; anon_direct_acl: boolean; auth_execute: boolean; service_execute: boolean }>(`
      SELECT has_table_privilege('anon', 'public.future_org_alignment_table', 'SELECT') AS anon_table,
        has_sequence_privilege('anon', 'public.future_org_alignment_seq', 'USAGE') AS anon_sequence,
        has_function_privilege('anon', 'public.future_org_alignment_function()', 'EXECUTE') AS anon_execute,
        EXISTS (SELECT 1 FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'public.future_org_alignment_function()'::regprocedure)) a
          WHERE a.grantee = to_regrole('anon')::oid AND a.privilege_type = 'EXECUTE') AS anon_direct_acl,
        has_function_privilege('authenticated', 'public.future_org_alignment_function()', 'EXECUTE') AS auth_execute,
        has_function_privilege('service_role', 'public.future_org_alignment_function()', 'EXECUTE') AS service_execute
    `);
    expect(future.rows[0]).toEqual({
      anon_table: false, anon_sequence: false, anon_execute: true, anon_direct_acl: false,
      auth_execute: true, service_execute: true,
    });

    await db.exec(`SET ROLE supabase_admin;
      CREATE TABLE public.future_admin_org_alignment_table (id integer);
      CREATE SEQUENCE public.future_admin_org_alignment_seq;
      CREATE FUNCTION public.future_admin_org_alignment_function() RETURNS text LANGUAGE sql AS $$ SELECT 'ok'::text $$;
      RESET ROLE`);
    const futureAdmin = await db.query<{ anon_table: boolean; anon_sequence: boolean; anon_execute: boolean; anon_direct_acl: boolean }>(`
      SELECT has_table_privilege('anon', 'public.future_admin_org_alignment_table', 'SELECT') AS anon_table,
        has_sequence_privilege('anon', 'public.future_admin_org_alignment_seq', 'USAGE') AS anon_sequence,
        has_function_privilege('anon', 'public.future_admin_org_alignment_function()', 'EXECUTE') AS anon_execute,
        EXISTS (SELECT 1 FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'public.future_admin_org_alignment_function()'::regprocedure)) a
          WHERE a.grantee = to_regrole('anon')::oid AND a.privilege_type = 'EXECUTE') AS anon_direct_acl
    `);
    expect(futureAdmin.rows[0]).toEqual({ anon_table: true, anon_sequence: true, anon_execute: true, anon_direct_acl: true });
  });

  it('removes API-role EXECUTE from trigger-only functions without disabling trigger firing or service RPCs', async () => {
    const triggerAcl = await db.query<{ anon: boolean; authenticated: boolean; service_role: boolean }>(`
      SELECT has_function_privilege('anon', 'public.org_alignment_cases_anonymity_guard()', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'public.org_alignment_cases_anonymity_guard()', 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', 'public.org_alignment_cases_anonymity_guard()', 'EXECUTE') AS service_role
    `);
    expect(triggerAcl.rows[0]).toEqual({ anon: false, authenticated: false, service_role: false });
    await db.exec(`SET ROLE service_role; UPDATE public.org_alignment_cases SET body = 'changed' WHERE id = 1; RESET ROLE`);
    const row = await db.query<{ body: string }>(`SELECT body FROM public.org_alignment_cases WHERE id = 1`);
    expect(row.rows[0].body).toBe('changed:triggered');

    await db.exec(`SET ROLE service_role; SELECT public.org_alignment_service_rpc(); RESET ROLE`);
    await expect(db.exec(`SET ROLE anon; SELECT public.org_alignment_service_rpc();`)).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  });

  it('revokes EXECUTE from all twenty public routines including unconnected touch_updated_at without changing trigger attachments', async () => {
    const inventory = await db.query<{
      routine_count: number; connected_public_functions: number; touch_exists: boolean; touch_attached: number;
      touch_anon: boolean; touch_authenticated: boolean; touch_service_role: boolean;
      private_guard_attached: number; private_guard_acl_unchanged: boolean;
    }>(`
      SELECT
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prorettype = 'trigger'::regtype) AS routine_count,
        (SELECT count(DISTINCT p.oid)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
          JOIN pg_namespace pn ON pn.oid = p.pronamespace
          WHERE NOT t.tgisinternal AND n.nspname = 'public' AND pn.nspname = 'public'
            AND p.prorettype = 'trigger'::regtype) AS connected_public_functions,
        EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'touch_updated_at'
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype) AS touch_exists,
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE NOT t.tgisinternal AND n.nspname = 'public' AND p.proname = 'touch_updated_at') AS touch_attached,
        has_function_privilege('anon', 'public.touch_updated_at()', 'EXECUTE') AS touch_anon,
        has_function_privilege('authenticated', 'public.touch_updated_at()', 'EXECUTE') AS touch_authenticated,
        has_function_privilege('service_role', 'public.touch_updated_at()', 'EXECUTE') AS touch_service_role,
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_namespace pn ON pn.oid = p.pronamespace
          WHERE NOT t.tgisinternal AND n.nspname = 'public' AND pn.nspname = 'rls_private'
            AND p.proname = 'progress_logs_guard_identity') AS private_guard_attached,
        (SELECT b.proacl IS NOT DISTINCT FROM p.proacl
          FROM _progress_logs_guard_acl_before b JOIN pg_proc p ON p.oid = b.oid) AS private_guard_acl_unchanged
    `);
    expect(inventory.rows[0]).toEqual({
      routine_count: 20, connected_public_functions: 19, touch_exists: true, touch_attached: 0,
      touch_anon: false, touch_authenticated: false, touch_service_role: false,
      private_guard_attached: 1, private_guard_acl_unchanged: true,
    });
  });

  it('leaves the authenticated RLS helper grant intact', async () => {
    const result = await db.query<{ anon: boolean; authenticated: boolean }>(`
      SELECT has_function_privilege('anon', 'rls_private.role_probe(uuid)', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'rls_private.role_probe(uuid)', 'EXECUTE') AS authenticated
    `);
    expect(result.rows[0]).toEqual({ anon: false, authenticated: true });
  });

  it('runs the read-only postcheck against the measured allowlist', async () => {
    const precheck = await db.query<{ section: string; object_name: string; observed: string; expected: string }>(PRECHECK);
    const supabaseAdminDefault = precheck.rows.find((row) => row.section === 'default_acl'
      && row.object_name.startsWith('supabase_admin / public /'));
    expect(supabaseAdminDefault?.expected).toContain('residual: not changed');
    const touchInventory = precheck.rows.find((row) => row.section === 'trigger_function'
      && row.object_name === 'public.touch_updated_at()');
    expect(touchInventory?.expected).toContain('attachment separately');
    const attachmentInventory = precheck.rows.find((row) => row.section === 'trigger_attachment_state');
    expect(attachmentInventory?.observed).toContain('public_connected_functions=19');

    const result = await db.query<{ check_name: string; result: string; detail: string }>(POSTCHECK);
    const byName = Object.fromEntries(result.rows.map((row) => [row.check_name, row]));
    expect(byName.org_alignment_relations.result).toBe('PASS');
    expect(byName.org_alignment_columns.result).toBe('PASS');
    expect(byName.org_alignment_sequences.result).toBe('PASS');
    expect(byName.trigger_function_execute.result).toBe('PASS');
    expect(byName.trigger_attachment_state.result).toBe('PASS');
    expect(byName.trigger_attachment_state.detail).toContain('touch_updated_at_connections=0');
    expect(byName.public_default_anon.result).toBe('PASS');
    expect(byName.supabase_admin_public_anon_default.result).toBe('INFO');
    expect(byName.supabase_admin_public_anon_default.detail).not.toContain('none recorded');
    expect(byName.future_function_PUBLIC_default.result).toBe('INFO');
    expect(byName.rls_private_access.result).toBe('INFO');
    expect(byName.trigger_function_execute.detail).toContain('public_trigger_functions=20/20');
  });
});
