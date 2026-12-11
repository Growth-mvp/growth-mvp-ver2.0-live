import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261211000100_stage4_use_draft_service_rpc.sql'), 'utf8');
const PRECHECK = fs.readFileSync(path.join(__dirname, '../manual/20261211_stage4_rpc_release_precheck.sql'), 'utf8');
const BASE = fs.readFileSync(path.join(__dirname, '../pending/20261110_stage4_plan_documents.sql'), 'utf8');
const triggerFunction = (name: string) => {
  const found = BASE.match(new RegExp(`create or replace function public\\.${name}\\(\\)[\\s\\S]*?\\n\\$\\$;`, 'i'))?.[0];
  if (!found) throw new Error(`Could not extract ${name} from the Stage 4 base SQL`);
  return found;
};
const OWNER_FN = triggerFunction('stage4_plan_documents_owner');
const DRAFT_GUARD_FN = triggerFunction('stage4_plan_documents_draft_guard');
const AUDIT_FN = triggerFunction('stage4_plan_documents_audit');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

const COMPANY_A = '10000000-0000-4000-8000-000000000001';
const COMPANY_B = '10000000-0000-4000-8000-000000000002';
const ADMIN_A = '10000000-0000-4000-8000-000000000011';
const MANAGER_A = '10000000-0000-4000-8000-000000000012';
const MEMBER_A = '10000000-0000-4000-8000-000000000013';
const MANAGER_B = '10000000-0000-4000-8000-000000000014';
const STRATEGY_A = '20000000-0000-4000-8000-000000000001';
const STRATEGY_B = '20000000-0000-4000-8000-000000000002';
const DOCUMENT_A = '30000000-0000-4000-8000-000000000001';

describeDb('STAGE4 service-only draft replacement RPC', () => {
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
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        ('${COMPANY_A}', '${ADMIN_A}', 'admin'),
        ('${COMPANY_A}', '${MANAGER_A}', 'manager'),
        ('${COMPANY_A}', '${MEMBER_A}', 'member'),
        ('${COMPANY_B}', '${MANAGER_B}', 'manager');
      CREATE TABLE public.strategy_data (id uuid PRIMARY KEY, company_id uuid NOT NULL, departments jsonb NOT NULL);
      INSERT INTO public.strategy_data VALUES
        ('${STRATEGY_A}', '${COMPANY_A}', '[{"projects":[{"id":"project-a"}]}]'),
        ('${STRATEGY_B}', '${COMPANY_B}', '[{"projects":[{"id":"project-b"}]}]');
      CREATE TABLE public.stage4_plan_documents (
        id uuid PRIMARY KEY,
        company_id uuid NOT NULL,
        strategy_id uuid NOT NULL,
        project_id text NOT NULL,
        status text NOT NULL,
        version integer NOT NULL,
        ai_draft jsonb NOT NULL,
        user_edits jsonb NOT NULL,
        adopted boolean NOT NULL DEFAULT false,
        adoption jsonb,
        regulatory jsonb NOT NULL DEFAULT '{}'::jsonb,
        started boolean NOT NULL DEFAULT false,
        start_info jsonb,
        created_by uuid NOT NULL,
        updated_by uuid NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.stage4_plan_document_events (
        id bigserial PRIMARY KEY,
        document_id uuid,
        company_id uuid,
        strategy_id uuid,
        project_id text,
        action text,
        version integer,
        actor_user_id uuid,
        payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO public.stage4_plan_documents (
        id, company_id, strategy_id, project_id, status, version, ai_draft, user_edits, created_by, updated_by
      ) VALUES (
        '${DOCUMENT_A}', '${COMPANY_A}', '${STRATEGY_A}', 'project-a', 'DRAFT', 4,
        '{"plan":{"goal":"old"}}', '{"goal":"keep"}', '${ADMIN_A}', '${ADMIN_A}'
      );
      ${OWNER_FN}
      ${DRAFT_GUARD_FN}
      ${AUDIT_FN}
      CREATE TRIGGER stage4_plan_documents_draft_guard_trg
        BEFORE UPDATE ON public.stage4_plan_documents
        FOR EACH ROW EXECUTE FUNCTION public.stage4_plan_documents_draft_guard();
      CREATE TRIGGER stage4_plan_documents_audit_trg
        AFTER INSERT OR UPDATE ON public.stage4_plan_documents
        FOR EACH ROW EXECUTE FUNCTION public.stage4_plan_documents_audit();
      CREATE FUNCTION public.stage4_use_draft(
        uuid, uuid, text, integer, jsonb, jsonb
      ) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
      GRANT EXECUTE ON FUNCTION public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb)
        TO anon, authenticated, service_role;
    `);
    await db.exec(MIGRATION);
  }, 120_000);

  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await db.exec(`
      UPDATE public.stage4_plan_documents
      SET status = 'DRAFT', version = 4, ai_draft = '{"plan":{"goal":"old"}}',
          user_edits = '{"goal":"keep"}', adopted = false, adoption = null,
          regulatory = '{}'::jsonb, started = false, start_info = null,
          updated_by = '${ADMIN_A}'
      WHERE id = '${DOCUMENT_A}';
      TRUNCATE public.stage4_plan_document_events RESTART IDENTITY;
    `);
  });

  async function replaceAsService(args: {
    companyId?: string; strategyId?: string; projectId?: string; version?: number; actorId?: string;
    aiDraft?: unknown; userEdits?: unknown;
  } = {}) {
    await db.exec('SET ROLE service_role');
    try {
      return await db.query<{ result: any }>(
        `SELECT public.stage4_use_draft_verified($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb) AS result`,
        [
          args.companyId ?? COMPANY_A,
          args.strategyId ?? STRATEGY_A,
          args.projectId ?? 'project-a',
          args.version ?? 4,
          args.actorId ?? MANAGER_A,
          JSON.stringify(args.aiDraft ?? { plan: { goal: 'new' } }),
          JSON.stringify(args.userEdits ?? { goal: 'keep' }),
        ],
      );
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  it('allows the verified server path, advances the version, records the actor, and fires the audit trigger', async () => {
    const result = await replaceAsService();
    expect(result.rows[0].result).toMatchObject({ status: 'REPLACED' });
    const row = await db.query<{ version: number; updated_by: string; ai_draft: unknown; user_edits: unknown }>(
      `SELECT version, updated_by, ai_draft, user_edits FROM public.stage4_plan_documents WHERE id = $1`, [DOCUMENT_A],
    );
    expect(row.rows[0]).toMatchObject({ version: 5, updated_by: MANAGER_A, ai_draft: { plan: { goal: 'new' } }, user_edits: { goal: 'keep' } });
    const events = await db.query<{ action: string; version: number; actor_user_id: string; payload: any }>(
      `SELECT action, version, actor_user_id, payload FROM public.stage4_plan_document_events`,
    );
    expect(events.rows).toContainEqual(expect.objectContaining({
      action: 'DRAFT_REPLACED', version: 5, actor_user_id: MANAGER_A,
      payload: expect.objectContaining({ previousDraft: { plan: { goal: 'old' } } }),
    }));
  });

  it.each([MEMBER_A, MANAGER_B])('rejects a member or a user from another company (%s)', async (actorId) => {
    const result = await replaceAsService({ actorId });
    expect(result.rows[0].result).toEqual({ status: 'DENIED' });
    const row = await db.query<{ version: number; updated_by: string }>(
      `SELECT version, updated_by FROM public.stage4_plan_documents WHERE id = $1`, [DOCUMENT_A],
    );
    expect(row.rows[0]).toMatchObject({ version: 4, updated_by: ADMIN_A });
  });

  it('rejects a strategy/project pair from another company', async () => {
    const result = await replaceAsService({ strategyId: STRATEGY_B, projectId: 'project-b' });
    expect(result.rows[0].result).toEqual({ status: 'NOT_FOUND' });
  });

  it('rejects a stale document version without changing the row or writing an event', async () => {
    const result = await replaceAsService({ version: 3 });
    expect(result.rows[0].result).toMatchObject({ status: 'CONFLICT', version: 4 });
    const events = await db.query(`SELECT id FROM public.stage4_plan_document_events`);
    expect(events.rows).toHaveLength(0);
  });

  it('preserves user_edits validation', async () => {
    const result = await replaceAsService({ userEdits: { goal: 'forged' } });
    expect(result.rows[0].result).toEqual({ status: 'INVALID' });
  });

  it('removes the old authenticated RPC and grants the new RPC only to service_role', async () => {
    const acl = await db.query<{ old_auth: boolean; new_anon: boolean; new_auth: boolean; new_service: boolean }>(`
      SELECT
        has_function_privilege('authenticated', 'public.stage4_use_draft(uuid,uuid,text,integer,jsonb,jsonb)', 'EXECUTE') AS old_auth,
        has_function_privilege('anon', 'public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)', 'EXECUTE') AS new_anon,
        has_function_privilege('authenticated', 'public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)', 'EXECUTE') AS new_auth,
        has_function_privilege('service_role', 'public.stage4_use_draft_verified(uuid,uuid,text,integer,uuid,jsonb,jsonb)', 'EXECUTE') AS new_service
    `);
    expect(acl.rows[0]).toEqual({ old_auth: false, new_anon: false, new_auth: false, new_service: true });

    await db.exec('SET ROLE authenticated');
    try {
      await expect(db.query(`SELECT public.stage4_use_draft('${COMPANY_A}', '${STRATEGY_A}', 'project-a', 4, '{}'::jsonb, '{}'::jsonb)`))
        .rejects.toThrow(/permission denied/i);
      await expect(db.query(`SELECT public.stage4_use_draft_verified(
        '${COMPANY_A}', '${STRATEGY_A}', 'project-a', 4, '${MANAGER_A}', '{}'::jsonb, '{}'::jsonb
      )`)).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  it('runs the release precheck in a read-only transaction', async () => {
    const results = await db.exec(PRECHECK);
    expect(results.length).toBeGreaterThan(0);
    const documentTable = results.flatMap((result) => result.rows ?? []).find((row: any) =>
      row.requested_table === 'public.stage4_plan_documents',
    );
    expect(documentTable).toMatchObject({ resolved_table: 'stage4_plan_documents', owner: 'postgres', rls_enabled: false });
  });
});
