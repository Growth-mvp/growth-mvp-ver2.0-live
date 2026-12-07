import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const SQL = fs.readFileSync(path.join(__dirname, '20261209000000_phase3_provision_invite_atomicity.sql'), 'utf8');
const OWNER = '10000000-0000-4000-8000-000000000001';
const MEMBER = '10000000-0000-4000-8000-000000000002';
const INVITE = '20000000-0000-4000-8000-000000000001';
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

describeDb('PHASE3 provisioning/invite atomicity migration (PostgreSQL-compatible engine)', () => {
  let db: PGliteType;
  let companyId: string;

  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon nologin;
      CREATE ROLE authenticated nologin;
      CREATE ROLE service_role nologin bypassrls;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
      CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, created_by uuid NOT NULL);
      CREATE TABLE public.company_members (
        company_id uuid NOT NULL, user_id uuid NOT NULL,
        role text NOT NULL CHECK (role IN ('admin', 'manager', 'member')),
        department_id uuid, PRIMARY KEY (company_id, user_id)
      );
      CREATE TABLE public.company_invites (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, email text NOT NULL,
        role text NOT NULL CHECK (role IN ('admin', 'manager', 'member')),
        expires_at timestamptz NOT NULL, accepted_at timestamptz, accepted_by uuid
      );
    `);
    await db.exec(SQL);
    await db.query(`
      INSERT INTO auth.users VALUES
        ($1, 'owner@example.com', now()),
        ($2, 'member@example.com', now())
    `, [OWNER, MEMBER]);
  }, 120_000);

  beforeEach(async () => {
    await db.exec('TRUNCATE public.company_invites, public.company_members, public.companies');
    await db.query<{ id: string }>(`INSERT INTO public.companies (name, created_by) VALUES ('Fixture company', $1) RETURNING id`, [OWNER]).then((r) => {
      companyId = r.rows[0].id as string;
    });
    await db.query(`INSERT INTO public.company_members (company_id, user_id, role) VALUES ($1, $2, 'admin')`, [companyId, OWNER]);
  });

  afterAll(async () => { await db.close(); });

  it('provision_company creates company and admin membership as one retry-safe operation', async () => {
    await db.query(`DELETE FROM public.company_members WHERE user_id = $1`, [MEMBER]);
    const result = await db.query<{ id: string }>(`SELECT public.provision_company($1, 'Member company') AS id`, [MEMBER]);
    const retry = await db.query<{ id: string }>(`SELECT public.provision_company($1, 'Ignored retry name') AS id`, [MEMBER]);
    const counts = await db.query<{ companies: number; memberships: number }>(`
      SELECT (SELECT count(*)::int FROM public.companies WHERE id = $1) AS companies,
             (SELECT count(*)::int FROM public.company_members WHERE user_id = $2) AS memberships
    `, [result.rows[0].id, MEMBER]);
    expect(retry.rows[0].id).toBe(result.rows[0].id);
    expect(counts.rows[0]).toEqual({ companies: 1, memberships: 1 });
  });

  it('invite membership and consumption commit together and retries are idempotent', async () => {
    await db.query(`INSERT INTO public.company_invites VALUES ($1, $2, 'member@example.com', 'manager', now() + interval '1 day', null, null)`, [INVITE, companyId]);
    const accepted = await db.query(`SELECT * FROM public.accept_company_invite($1, $2, 'member@example.com')`, [INVITE, MEMBER]);
    const retry = await db.query<{ company_id: string; role: string }>(`SELECT * FROM public.accept_company_invite($1, $2, 'member@example.com')`, [INVITE, MEMBER]);
    const counts = await db.query<{ members: number; accepted: number }>(`
      SELECT (SELECT count(*)::int FROM public.company_members WHERE company_id = $1) AS members,
             (SELECT count(*)::int FROM public.company_invites WHERE id = $2 AND accepted_by = $3) AS accepted
    `, [companyId, INVITE, MEMBER]);
    expect(accepted.rows).toEqual([{ company_id: companyId, role: 'manager' }]);
    expect(retry.rows).toEqual(accepted.rows);
    expect(counts.rows[0]).toEqual({ members: 2, accepted: 1 });
  });

  it('email mismatch or expiry leaves membership and invite unchanged', async () => {
    await db.query(`INSERT INTO public.company_invites VALUES ($1, $2, 'member@example.com', 'member', now() + interval '1 day', null, null)`, [INVITE, companyId]);
    await expect(db.query(`SELECT * FROM public.accept_company_invite($1, $2, 'other@example.com')`, [INVITE, MEMBER])).rejects.toThrow('email_mismatch');
    let state = await db.query<{ members: number; accepted: number }>(`
      SELECT (SELECT count(*)::int FROM public.company_members WHERE company_id = $1) AS members,
             (SELECT count(*)::int FROM public.company_invites WHERE id = $2 AND accepted_at IS NOT NULL) AS accepted
    `, [companyId, INVITE]);
    expect(state.rows[0]).toEqual({ members: 1, accepted: 0 });

    await db.query(`UPDATE public.company_invites SET expires_at = now() - interval '1 day' WHERE id = $1`, [INVITE]);
    await expect(db.query(`SELECT * FROM public.accept_company_invite($1, $2, 'member@example.com')`, [INVITE, MEMBER])).rejects.toThrow('invite_expired');
    state = await db.query(`
      SELECT (SELECT count(*)::int FROM public.company_members WHERE company_id = $1) AS members,
             (SELECT count(*)::int FROM public.company_invites WHERE id = $2 AND accepted_at IS NOT NULL) AS accepted
    `, [companyId, INVITE]);
    expect(state.rows[0]).toEqual({ members: 1, accepted: 0 });
  });

  it('only service_role may execute the security-definer RPCs', async () => {
    for (const fn of ['public.provision_company(uuid,text)', 'public.accept_company_invite(uuid,uuid,text)']) {
      expect((await db.query<{ allowed: boolean }>(`SELECT has_function_privilege('service_role', $1, 'execute') AS allowed`, [fn])).rows[0].allowed).toBe(true);
      for (const role of ['anon', 'authenticated']) {
        expect((await db.query<{ allowed: boolean }>(`SELECT has_function_privilege($1, $2, 'execute') AS allowed`, [role, fn])).rows[0].allowed).toBe(false);
      }
    }
  });
});
