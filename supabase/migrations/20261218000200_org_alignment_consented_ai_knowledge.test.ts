import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000200_org_alignment_consented_ai_knowledge.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describeDb('consented org knowledge migration', () => {
  let db: PGliteType;
  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon nologin;
      CREATE ROLE authenticated nologin;
      CREATE ROLE service_role nologin bypassrls;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES ('${USER_A}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY_A}');
    `);
    await db.exec(MIGRATION);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  it('stores only a distinct summary and consent record, with direct access restricted to service_role', async () => {
    const columns = await db.query<{ column_name: string }>(`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'org_alignment_consented_ai_knowledge'
    `);
    const names = columns.rows.map(({ column_name }) => column_name);
    expect(names).not.toEqual(expect.arrayContaining(['case_id', 'raw_responses', 'respondent_names', 'respondent_roster', 'salary', 'individual_rating']));
    expect(names).toEqual(expect.arrayContaining(['company_id', 'owner_user_id', 'summary', 'purpose', 'audience_roles', 'expires_at', 'share_consent_at', 'ai_reuse_consent_at', 'approval_status']));
    const privileges = await db.query<{ can_read: boolean; can_write: boolean }>(`
      SELECT has_table_privilege('authenticated', 'public.org_alignment_consented_ai_knowledge', 'SELECT') AS can_read,
             has_table_privilege('authenticated', 'public.org_alignment_consented_ai_knowledge', 'INSERT') AS can_write
    `);
    expect(privileges.rows[0]).toEqual({ can_read: false, can_write: false });
    await expect(Promise.resolve().then(() => db.exec(`SET ROLE authenticated; SELECT * FROM public.org_alignment_consented_ai_knowledge`))).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
    await db.exec(`SET ROLE service_role;
      INSERT INTO public.org_alignment_consented_ai_knowledge(company_id, owner_user_id, title, summary, audience_roles, expires_at, share_consent_at)
      VALUES ('${COMPANY_A}', '${USER_A}', 'Fixture', 'Fictional summary', ARRAY['member'], now() + interval '30 days', now());
      RESET ROLE`);
    const saved = await db.query<{ ai_reuse_consent_at: string | null; approval_status: string }>(`
      SELECT ai_reuse_consent_at, approval_status FROM public.org_alignment_consented_ai_knowledge
    `);
    expect(saved.rows).toEqual([{ ai_reuse_consent_at: null, approval_status: 'pending_review' }]);
  });
});
