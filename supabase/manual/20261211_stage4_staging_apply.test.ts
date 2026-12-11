import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const APPLY = fs.readFileSync(path.join(__dirname, '20261211_stage4_staging_apply.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

const COMPANY = '10000000-0000-4000-8000-000000000001';
const ADMIN = '10000000-0000-4000-8000-000000000011';
const MANAGER = '10000000-0000-4000-8000-000000000012';
const MEMBER = '10000000-0000-4000-8000-000000000013';
const STRATEGY = '20000000-0000-4000-8000-000000000001';
const ADMIN_DOC = '30000000-0000-4000-8000-000000000001';
const MANAGER_DOC = '30000000-0000-4000-8000-000000000002';
const TRANSITION_DOC = '30000000-0000-4000-8000-000000000003';

describeDb('STAGE4 staging SQL role hardening', () => {
  let db: PGliteType;

  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon nologin;
      CREATE ROLE authenticated nologin;
      CREATE ROLE service_role nologin bypassrls;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL);
      CREATE TABLE public.company_members (company_id uuid NOT NULL, user_id uuid NOT NULL, role text NOT NULL);
      CREATE TABLE public.strategy_data (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, departments jsonb NOT NULL, revision integer NOT NULL DEFAULT 1
      );
      GRANT SELECT ON public.company_members TO authenticated;
      INSERT INTO public.companies VALUES ('${COMPANY}', 'fictional-company');
      INSERT INTO public.company_members VALUES
        ('${COMPANY}', '${ADMIN}', 'admin'),
        ('${COMPANY}', '${MANAGER}', 'manager'),
        ('${COMPANY}', '${MEMBER}', 'member');
      INSERT INTO public.strategy_data (id, company_id, departments, revision) VALUES
        ('${STRATEGY}', '${COMPANY}', '[{"projects":[{"id":"project-a"},{"id":"project-b"},{"id":"project-c"}]}]', 7);
    `);
    await db.exec(APPLY);
  }, 120_000);

  afterAll(async () => { await db.close(); });

  async function asAuthenticated<T>(userId: string, query: string, params: unknown[] = []) {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    try {
      return await db.query<T>(query, params);
    } finally {
      await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
    }
  }

  it('enforces admin/manager direct DML, preserves normal writes, service-only replacement, and audit', async () => {
    const acl = await db.query<{ policy_name: string; permissive: string; roles: string[]; cmd: string }>(`
      SELECT policyname AS policy_name, permissive, roles, cmd
      FROM pg_policies
      WHERE schemaname='public' AND tablename='stage4_plan_documents'
        AND policyname LIKE 'phase1_plan_%_guard'
      ORDER BY policyname
    `);
    expect(acl.rows).toEqual([
      { policy_name: 'phase1_plan_delete_guard', permissive: 'RESTRICTIVE', roles: ['authenticated'], cmd: 'DELETE' },
      { policy_name: 'phase1_plan_insert_guard', permissive: 'RESTRICTIVE', roles: ['authenticated'], cmd: 'INSERT' },
      { policy_name: 'phase1_plan_update_guard', permissive: 'RESTRICTIVE', roles: ['authenticated'], cmd: 'UPDATE' },
    ]);

    // Admin and manager can create and edit within the company.
    await asAuthenticated(ADMIN, `
      INSERT INTO public.stage4_plan_documents
        (id,company_id,strategy_id,project_id,status,ai_draft,user_edits,created_by,updated_by)
      VALUES ($1,$2,$3,'project-a','DRAFT','{"goal":"seed"}','{}',$4,$4)
    `, [ADMIN_DOC, COMPANY, STRATEGY, ADMIN]);
    await asAuthenticated(MANAGER, `
      UPDATE public.stage4_plan_documents
      SET user_edits='{"goal":"manager-edit"}', version=version+1, updated_by=$2
      WHERE id=$1
    `, [ADMIN_DOC, MANAGER]);

    await asAuthenticated(MANAGER, `
      INSERT INTO public.stage4_plan_documents
        (id,company_id,strategy_id,project_id,status,ai_draft,user_edits,created_by,updated_by)
      VALUES ($1,$2,$3,'project-b','DRAFT','{"goal":"manager-seed"}','{}',$4,$4)
    `, [MANAGER_DOC, COMPANY, STRATEGY, MANAGER]);
    await asAuthenticated(ADMIN, `
      INSERT INTO public.stage4_plan_documents
        (id,company_id,strategy_id,project_id,status,ai_draft,user_edits,created_by,updated_by)
      VALUES ($1,$2,$3,'project-c','DRAFT','{"goal":"transition-seed"}','{}',$4,$4)
    `, [TRANSITION_DOC, COMPANY, STRATEGY, ADMIN]);

    await asAuthenticated(ADMIN, `
      UPDATE public.stage4_plan_documents
      SET adopted=true,
          adoption='{"version":1,"by":"${ADMIN}","at":"test","edits":{}}',
          version=version+1, updated_by=$2
      WHERE id=$1
    `, [TRANSITION_DOC, ADMIN]);
    await asAuthenticated(MANAGER, `
      UPDATE public.stage4_plan_documents
      SET started=true,
          start_info='{"version":2,"by":"${MANAGER}","at":"test"}',
          version=version+1, updated_by=$2
      WHERE id=$1
    `, [TRANSITION_DOC, MANAGER]);

    // Members can read the collaboration row but cannot insert or update it via Data API.
    const visible = await asAuthenticated<{ id: string }>(MEMBER,
      `SELECT id FROM public.stage4_plan_documents WHERE id=$1`, [ADMIN_DOC]);
    expect(visible.rows).toHaveLength(1);
    await expect(asAuthenticated(MEMBER, `
      INSERT INTO public.stage4_plan_documents
        (company_id,strategy_id,project_id,status,ai_draft,user_edits,created_by,updated_by)
      VALUES ($1,$2,'project-a','DRAFT','{"goal":"member"}','{}',$3,$3)
    `, [COMPANY, STRATEGY, MEMBER])).rejects.toThrow(/row-level security/i);

    const memberUpdate = await asAuthenticated(MEMBER, `
      UPDATE public.stage4_plan_documents
      SET user_edits='{"goal":"forged"}', version=version+1, updated_by=$2
      WHERE id=$1 RETURNING id
    `, [ADMIN_DOC, MEMBER]);
    expect(memberUpdate.rows).toHaveLength(0);

    const memberAdoption = await asAuthenticated(MEMBER, `
      UPDATE public.stage4_plan_documents
      SET adopted=true, adoption='{"version":2,"by":"${MEMBER}","at":"test","edits":{}}',
          version=version+1, updated_by=$2
      WHERE id=$1 RETURNING id
    `, [ADMIN_DOC, MEMBER]);
    expect(memberAdoption.rows).toHaveLength(0);

    const memberStart = await asAuthenticated(MEMBER, `
      UPDATE public.stage4_plan_documents
      SET adopted=true, adoption='{"version":2,"by":"${MEMBER}","at":"test","edits":{}}',
          started=true, start_info='{"version":2,"by":"${MEMBER}","at":"test"}',
          version=version+1, updated_by=$2
      WHERE id=$1 RETURNING id
    `, [ADMIN_DOC, MEMBER]);
    expect(memberStart.rows).toHaveLength(0);

    const memberDelete = await asAuthenticated(MEMBER,
      `DELETE FROM public.stage4_plan_documents WHERE id=$1 RETURNING id`, [ADMIN_DOC]);
    expect(memberDelete.rows).toHaveLength(0);

    // A manager can delete; the event FK cascade follows the existing schema.
    const managerDelete = await asAuthenticated(MANAGER,
      `DELETE FROM public.stage4_plan_documents WHERE id=$1 RETURNING id`, [MANAGER_DOC]);
    expect(managerDelete.rows).toHaveLength(1);

    // The new verified RPC remains executable by service_role and uses the actor's membership.
    await db.exec('SET ROLE service_role');
    let replacement;
    try {
      replacement = await db.query<{ result: { status: string; row: { version: number; updated_by: string } } }>(`
        SELECT public.stage4_use_draft_verified(
          $1,$2,'project-a',2,$3,'{"goal":"verified"}'::jsonb,'{"goal":"manager-edit"}'::jsonb
        ) AS result
      `, [COMPANY, STRATEGY, MANAGER]);
    } finally {
      await db.exec('RESET ROLE');
    }
    expect(replacement?.rows[0].result).toMatchObject({
      status: 'REPLACED', row: { version: 3, updated_by: MANAGER },
    });

    const events = await db.query<{ action: string; actor_user_id: string }>(`
      SELECT action, actor_user_id FROM public.stage4_plan_document_events
      WHERE document_id=$1 ORDER BY created_at, action
    `, [ADMIN_DOC]);
    expect(events.rows).toEqual(expect.arrayContaining([
      { action: 'GENERATED', actor_user_id: ADMIN },
      { action: 'SAVED', actor_user_id: MANAGER },
      { action: 'DRAFT_REPLACED', actor_user_id: MANAGER },
    ]));
    const transitionEvents = await db.query<{ action: string; actor_user_id: string }>(`
      SELECT action, actor_user_id FROM public.stage4_plan_document_events
      WHERE document_id=$1 ORDER BY created_at, action
    `, [TRANSITION_DOC]);
    expect(transitionEvents.rows).toEqual(expect.arrayContaining([
      { action: 'ADOPTED', actor_user_id: ADMIN },
      { action: 'STARTED', actor_user_id: MANAGER },
    ]));

    const finalRow = await db.query<{ version: number; adopted: boolean; started: boolean }>(
      `SELECT version, adopted, started FROM public.stage4_plan_documents WHERE id=$1`, [ADMIN_DOC],
    );
    expect(finalRow.rows[0]).toEqual({ version: 3, adopted: false, started: false });

    const rpcAcl = await db.query<{ old_auth: boolean; new_auth: boolean; new_service: boolean }>(`
      SELECT
        has_function_privilege('authenticated','public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)','EXECUTE') AS old_auth,
        has_function_privilege('authenticated','public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)','EXECUTE') AS new_auth,
        has_function_privilege('service_role','public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)','EXECUTE') AS new_service
    `);
    expect(rpcAcl.rows[0]).toEqual({ old_auth: false, new_auth: false, new_service: true });

    // Existing fixture data in pre-existing relations is unchanged by the setup/test paths.
    const originalRows = await db.query<{ revision: number; company_id: string }>(
      `SELECT revision, company_id FROM public.strategy_data WHERE id=$1`, [STRATEGY],
    );
    expect(originalRows.rows[0]).toEqual({ revision: 7, company_id: COMPANY });
  });
});
