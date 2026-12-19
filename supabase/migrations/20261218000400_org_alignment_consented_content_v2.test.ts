import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const BASE = fs.readFileSync(path.join(__dirname, '20261218000200_org_alignment_consented_ai_knowledge.sql'), 'utf8');
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000400_org_alignment_consented_content_v2.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CASE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describeDb('consented org knowledge content v2 migration', () => {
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
      INSERT INTO auth.users VALUES ('${USER}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY}');
      CREATE TABLE public.org_alignment_cases (id uuid PRIMARY KEY);
      INSERT INTO public.org_alignment_cases VALUES ('${CASE}');
    `);
    await db.exec(BASE);
    await db.exec(`SET ROLE service_role;
      INSERT INTO public.org_alignment_consented_ai_knowledge(company_id, owner_user_id, title, summary, audience_roles, expires_at, share_consent_at)
      VALUES ('${COMPANY}', '${USER}', 'Legacy title', 'Legacy summary', ARRAY['member'], now() + interval '30 days', now());
      RESET ROLE`);
    await db.exec(MIGRATION);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  it('preserves old rows and exact confirmation text while adding structured fields and a cascade-linked unique case source', async () => {
    const old = await db.query<{ source_case_id: string | null; structured_content: object; content_version: number; confirmed_content: string }>(`
      SELECT source_case_id, structured_content, content_version, confirmed_content FROM public.org_alignment_consented_ai_knowledge
    `);
    expect(old.rows).toEqual([{ source_case_id: null, structured_content: {}, content_version: 1, confirmed_content: 'Legacy title\nLegacy summary' }]);
    await db.exec(`SET ROLE service_role;
      INSERT INTO public.org_alignment_consented_ai_knowledge(company_id, owner_user_id, source_case_id, title, summary, confirmed_content, structured_content, audience_roles, expires_at, share_consent_at)
      VALUES ('${COMPANY}', '${USER}', '${CASE}', 'Fictional', 'Reviewed', 'Fictional\nReviewed', '{"employeeVoice":"fictional employee view"}', ARRAY['member'], now() + interval '30 days', now());
      RESET ROLE`);
    const unique = await db.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE indexname = 'org_alignment_consented_source_case_uidx'`);
    expect(unique.rows).toHaveLength(1);
    await db.exec(`DELETE FROM public.org_alignment_cases WHERE id = '${CASE}'`);
    const count = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.org_alignment_consented_ai_knowledge`);
    expect(count.rows[0].count).toBe(1);
  });
});
