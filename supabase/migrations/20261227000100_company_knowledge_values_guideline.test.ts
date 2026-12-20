import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const EMPLOYEE_SHARING_MIGRATION = fs.readFileSync(path.join(__dirname, '20261224000100_company_knowledge_employee_sharing.sql'), 'utf8');
const VALUES_GUIDELINE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261227000100_company_knowledge_values_guideline.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const SEARCH_SIGNATURE = 'public.search_company_knowledge_chunks(uuid,text,text,text,boolean,text[],integer)';
const COMPANY_A = '00000000-0000-4000-8000-0000000000c1';
const COMPANY_B = '00000000-0000-4000-8000-0000000000c2';
const MEMBER_X = '11111111-1111-4111-8111-111111111111';
const MEMBER_Y = '11111111-1111-4111-8111-111111111112';
const ITEM_ID = (n: string) => `00000000-0000-4000-8000-0000000001${n}`;
const TOKENS = ['行動', '評価', '経営方針', '規程'];

type Row = { n: string; kind: string; title: string; roles: string[]; jobs: string[]; tokens: string[]; company?: string; revoked?: boolean; expired?: boolean };
const ROWS: Row[] = [
  { n: '01', kind: 'action_guidelines', title: '行動指針（架空）', roles: ['admin', 'manager', 'member'], jobs: ['X'], tokens: ['行動'] },
  { n: '02', kind: 'official_policy', title: '旧経営方針（架空）', roles: ['admin', 'manager', 'member'], jobs: [], tokens: ['経営方針'] },
  { n: '03', kind: 'evaluation_criteria', title: '評価基準（架空）', roles: ['admin', 'manager', 'member'], jobs: ['X'], tokens: ['評価'] },
  { n: '04', kind: 'internal_regulation', title: '社内規程（架空）', roles: ['admin'], jobs: ['X'], tokens: ['規程'] },
  { n: '05', kind: 'action_guidelines', title: '取消済み行動指針（架空）', roles: ['admin', 'manager', 'member'], jobs: [], tokens: ['行動'], revoked: true },
  { n: '06', kind: 'action_guidelines', title: '期限切れ行動指針（架空）', roles: ['admin', 'manager', 'member'], jobs: [], tokens: ['行動'], expired: true },
  { n: '07', kind: 'action_guidelines', title: '他社の行動指針（架空）', roles: ['admin', 'manager', 'member'], jobs: [], tokens: ['行動'], company: COMPANY_B },
];

describeDb('company knowledge action guidelines migration (20261227)', () => {
  let db: PGliteType;
  let before = '';
  let afterMigration = '';
  let migrationError: string | null = null;
  const snapshot = async () => (await db.query<{ h: string }>(
    `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM company_knowledge_items t`,
  )).rows[0].h;
  const searchItemIds = async (company: string, role: string, job: string | null, grade: string | null, verified: boolean, tokens: string[]) =>
    (await db.query<{ item_id: string }>(
      'SELECT item_id FROM public.search_company_knowledge_chunks($1,$2,$3,$4,$5,$6::text[],100)',
      [company, role, job, grade, verified, tokens],
    )).rows.map((row) => row.item_id);
  const titlesFor = (ids: string[]) => [...new Set(ids.map((id) => ROWS.find((row) => ITEM_ID(row.n) === id)?.title ?? 'unknown'))].sort();

  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      CREATE TABLE companies (id uuid PRIMARY KEY);
      CREATE TABLE user_company_profiles (company_id uuid NOT NULL, user_id uuid NOT NULL, job_title text, grade_label text, knowledge_target_verified_at timestamptz, PRIMARY KEY (company_id, user_id));
      CREATE TABLE company_knowledge_items (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, topic_key text NOT NULL, kind text NOT NULL, title text NOT NULL, summary text NOT NULL,
        version_no int NOT NULL DEFAULT 1, content_version int NOT NULL DEFAULT 1, effective_from date, effective_until date,
        expires_at timestamptz NOT NULL, source_label text NOT NULL, audience_roles text[] NOT NULL, target_job_titles text[] NOT NULL DEFAULT '{}',
        target_grades text[] NOT NULL DEFAULT '{}', survey_name text, survey_period_from date, survey_period_until date, survey_questions jsonb,
        target_population text, population_count int, response_count int, usage_scope text, survey_metrics jsonb,
        approval_status text NOT NULL, approved_at timestamptz, revoked_at timestamptz, approved_by uuid, created_by uuid, revoked_by uuid,
        CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN ('official_policy','evaluation_criteria','survey_summary','organization_assessment_summary','internal_regulation','other_internal_material')),
        CONSTRAINT company_knowledge_evaluation_target_check CHECK (kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0 OR audience_roles = ARRAY['admin']::text[])
      );
      CREATE TABLE company_knowledge_item_chunks (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, item_id uuid NOT NULL REFERENCES company_knowledge_items(id) ON DELETE CASCADE,
        chunk_no int NOT NULL DEFAULT 0, heading text NOT NULL, content text NOT NULL, source_ref text NOT NULL DEFAULT '',
        reviewed boolean NOT NULL DEFAULT false, auto_safety_status text NOT NULL DEFAULT 'pending', search_tokens text[] NOT NULL DEFAULT '{}'
      );
      INSERT INTO companies VALUES ('${COMPANY_A}'), ('${COMPANY_B}');
      INSERT INTO user_company_profiles VALUES ('${COMPANY_A}', '${MEMBER_X}', 'X', '2', now()), ('${COMPANY_A}', '${MEMBER_Y}', 'Y', '2', now());
    `);
    const seed = async (rows: Row[]) => {
      for (const row of rows) {
        const expiresAt = row.expired ? new Date(Date.now() - 86400000) : new Date(Date.now() + 365 * 86400000);
        await db.query(
          `INSERT INTO company_knowledge_items (id, company_id, topic_key, kind, title, summary, expires_at, source_label, audience_roles, target_job_titles, approval_status, approved_at, revoked_at)
           VALUES ($1,$2,$3,$4,$5,'summary',$6,'架空資料',$7,$8,'approved', now(), $9)`,
          [ITEM_ID(row.n), row.company ?? COMPANY_A, `topic-${row.n}`, row.kind, row.title, expiresAt, row.roles, row.jobs, row.revoked ? new Date() : null],
        );
        await db.query(
          `INSERT INTO company_knowledge_item_chunks (id, company_id, item_id, chunk_no, heading, content, reviewed, auto_safety_status, search_tokens)
           VALUES ($1,$2,$3,0,'見出し','本文',true,'safe',$4)`,
          [`00000000-0000-4000-8000-0000000003${row.n}`, row.company ?? COMPANY_A, ITEM_ID(row.n), row.tokens],
        );
      }
    };
    await seed(ROWS.filter((row) => row.kind !== 'action_guidelines'));
    await db.exec(EMPLOYEE_SHARING_MIGRATION);
    before = await snapshot();
    try {
      await db.exec(VALUES_GUIDELINE_MIGRATION);
    } catch (error) {
      migrationError = error instanceof Error ? error.message : String(error);
    }
    afterMigration = await snapshot();
    await seed(ROWS.filter((row) => row.kind === 'action_guidelines'));
    await db.query(
      `INSERT INTO company_knowledge_item_chunks (id, company_id, item_id, chunk_no, heading, content, reviewed, auto_safety_status, search_tokens)
       VALUES ('00000000-0000-4000-8000-000000000399', $1, $2, 9, '保留', '保留本文', true, 'held', $3)`,
      [COMPANY_A, ITEM_ID('01'), ['行動']],
    );
  });

  afterAll(async () => { await db?.close(); });

  it('applies on top of the employee-sharing migration without error', () => {
    expect(migrationError).toBeNull();
  });

  it('leaves existing item values unchanged', () => {
    expect(afterMigration).toBe(before);
  });

  it('accepts action_guidelines and rejects unknown kinds', async () => {
    const insert = (kind: string) => db.query(
      `INSERT INTO company_knowledge_items (id, company_id, topic_key, kind, title, summary, expires_at, source_label, audience_roles, approval_status)
       VALUES (gen_random_uuid(), $1, 'k', $2, 't', 's', now() + interval '1 day', 'l', ARRAY['member'], 'draft')`,
      [COMPANY_A, kind],
    ).then(() => true, () => false);
    expect(await insert('action_guidelines')).toBe(true);
    expect(await insert('bogus_kind')).toBe(false);
  });

  it('shows the company-wide action guideline to a verified member even when another row targets a different job', async () => {
    expect(titlesFor(await searchItemIds(COMPANY_A, 'member', 'Y', null, true, TOKENS))).toEqual(['評価基準（架空）', '行動指針（架空）'].sort());
  });

  it('shows company-wide evaluation criteria to an unverified member without a job match', async () => {
    expect(titlesFor(await searchItemIds(COMPANY_A, 'member', null, null, false, TOKENS))).toEqual(['評価基準（架空）', '行動指針（架空）'].sort());
  });

  it('never retrieves legacy official_policy rows, even for admins', async () => {
    expect(await searchItemIds(COMPANY_A, 'admin', null, null, false, TOKENS)).not.toContain(ITEM_ID('02'));
  });

  it('keeps the verified job restriction on internal regulations for members', async () => {
    expect(await searchItemIds(COMPANY_A, 'member', 'Y', null, true, TOKENS)).not.toContain(ITEM_ID('04'));
  });

  it('shows internal regulations to admins', async () => {
    expect(titlesFor(await searchItemIds(COMPANY_A, 'admin', null, null, false, TOKENS))).toContain('社内規程（架空）');
  });

  it('excludes revoked, expired and other-company rows', async () => {
    const ids = await searchItemIds(COMPANY_A, 'admin', null, null, false, TOKENS);
    expect(ids).not.toEqual(expect.arrayContaining([ITEM_ID('05'), ITEM_ID('06'), ITEM_ID('07')]));
  });

  it('excludes held detail chunks even when they are marked reviewed', async () => {
    const held = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,ARRAY['行動']::text[],100) WHERE content = '保留本文'`,
      [COMPANY_A],
    );
    expect(held.rows[0].n).toBe(0);
  });

  it('grants the search function to service_role only', async () => {
    const privilege = async (role: string) => (await db.query<{ p: boolean }>(
      `SELECT has_function_privilege($1, '${SEARCH_SIGNATURE}'::regprocedure, 'EXECUTE') AS p`,
      [role],
    )).rows[0].p;
    expect(await privilege('anon')).toBe(false);
    expect(await privilege('authenticated')).toBe(false);
    expect(await privilege('service_role')).toBe(true);
  });
});
