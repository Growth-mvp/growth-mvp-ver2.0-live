import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const BASE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000100_company_knowledge.sql'), 'utf8');
const CHUNKS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261219000100_company_knowledge_chunks.sql'), 'utf8');
const SURVEY_METRICS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261220000100_company_knowledge_survey_metrics.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MANAGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describeDb('company knowledge survey metrics privileges', () => {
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
      GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES ('${ADMIN}'), ('${MANAGER}'), ('${MEMBER}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY_A}'), ('${COMPANY_B}');
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        ('${COMPANY_A}', '${ADMIN}', 'admin'), ('${COMPANY_A}', '${MANAGER}', 'manager'), ('${COMPANY_A}', '${MEMBER}', 'member');
      GRANT SELECT ON public.company_members TO authenticated;
      CREATE TABLE public.user_company_profiles (
        company_id uuid, user_id uuid, job_title text, updated_at timestamptz DEFAULT now(),
        PRIMARY KEY(company_id, user_id)
      );
      INSERT INTO public.user_company_profiles(company_id, user_id, job_title)
        VALUES ('${COMPANY_A}', '${MANAGER}', '営業部長'), ('${COMPANY_A}', '${MEMBER}', '開発者');
      GRANT SELECT, UPDATE ON public.user_company_profiles TO authenticated, service_role;
    `);
    await db.exec(BASE_MIGRATION);
    await db.exec(CHUNKS_MIGRATION);
    await db.exec(SURVEY_METRICS_MIGRATION);
    await db.exec(`
      SET ROLE service_role;
      INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no,
        effective_from, expires_at, source_label, audience_roles, survey_name, survey_period_from, survey_period_until,
        survey_questions, target_population, population_count, response_count, usage_scope, survey_metrics,
        approval_status, created_by, approved_by, approved_at)
      VALUES
        ('${COMPANY_A}', 'survey', 'survey_summary', '架空調査', '一般化された集計要約', 1, current_date - 1, now() + interval '1 year',
          '架空資料', ARRAY['admin', 'manager', 'member'], '架空調査', '2026-01-01', '2026-01-31', '["設問1"]'::jsonb,
          '全社員', 250, 200, '架空検証', '{"metrics":{"dataRowCount":200},"generalizedTopics":"架空の論点","excludedChunkKeys":[]}'::jsonb,
          'approved', '${ADMIN}', '${ADMIN}', now()),
        ('${COMPANY_A}', 'draft', 'official_policy', '未承認', '未承認', 1, current_date - 1, now() + interval '1 year',
          '架空規程', ARRAY['member'], NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          'draft', '${ADMIN}', NULL, NULL),
        ('${COMPANY_B}', 'other-survey', 'survey_summary', '他社調査', '他社の集計', 1, current_date - 1, now() + interval '1 year',
          '別資料', ARRAY['admin', 'manager', 'member'], '他社調査', '2026-01-01', '2026-01-31', '["設問1"]'::jsonb,
          '全社員', 250, 200, '別検証', '{"metrics":{"dataRowCount":200},"generalizedTopics":"他社の論点","excludedChunkKeys":[]}'::jsonb,
          'approved', '${ADMIN}', '${ADMIN}', now());
      RESET ROLE;
    `);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  async function readAs<T = unknown>(userId: string, sql: string) {
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${userId}', false); SET ROLE authenticated`);
    try {
      return await db.query<T>(sql);
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  it('keeps survey_metrics out of every authenticated grant and reachable only through the service role', async () => {
    const privilege = await db.query<{ allowed: boolean }>(`SELECT has_column_privilege('authenticated', 'public.company_knowledge_items', 'survey_metrics', 'SELECT') AS allowed`);
    expect(privilege.rows[0].allowed).toBe(false);
    await db.exec('SET ROLE service_role');
    const serviceRead = await db.query<{ metrics: { dataRowCount: number } }>(
      `SELECT survey_metrics->'metrics' AS metrics FROM public.company_knowledge_items WHERE topic_key='survey'`,
    );
    await db.exec('RESET ROLE');
    expect(serviceRead.rows[0].metrics).toEqual({ dataRowCount: 200 });
  });

  it.each([
    ['member', MEMBER, ['survey']],
    ['manager', MANAGER, ['survey']],
    ['admin', ADMIN, ['draft', 'survey']],
  ])('denies direct %s reads of survey_metrics while keeping allowed public columns readable', async (_role, userId, expectedTopics) => {
    await expect(readAs(userId, `SELECT survey_metrics FROM public.company_knowledge_items WHERE topic_key='survey'`)).rejects.toThrow();
    await expect(readAs(userId, `SELECT * FROM public.company_knowledge_items`)).rejects.toThrow();
    const visible = await readAs<{ topic_key: string }>(userId, `SELECT topic_key, title, summary FROM public.company_knowledge_items WHERE company_id='${COMPANY_A}' ORDER BY topic_key`);
    expect(visible.rows.map((row) => row.topic_key)).toEqual(expectedTopics);
  });

  it('keeps other companies and unapproved drafts out of direct member reads', async () => {
    const otherCompany = await readAs<{ topic_key: string }>(MEMBER,`SELECT topic_key FROM public.company_knowledge_items WHERE company_id='${COMPANY_B}'`);
    expect(otherCompany.rows).toEqual([]);
    const draft = await readAs<{ topic_key: string }>(MEMBER,`SELECT topic_key FROM public.company_knowledge_items WHERE topic_key='draft'`);
    expect(draft.rows).toEqual([]);
  });
});
