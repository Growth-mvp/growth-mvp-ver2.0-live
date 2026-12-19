import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const BASE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000100_company_knowledge.sql'), 'utf8');
const CHUNKS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261219000100_company_knowledge_chunks.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY = '11111111-1111-4111-8111-111111111111';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describeDb('company knowledge chunks migration', () => {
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
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES ('${ADMIN}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY}');
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES ('${COMPANY}', '${ADMIN}', 'admin');
      CREATE TABLE public.user_company_profiles (company_id uuid, user_id uuid, job_title text, updated_at timestamptz DEFAULT now(), PRIMARY KEY(company_id, user_id));
    `);
    await db.exec(BASE_MIGRATION);
    await db.exec(CHUNKS_MIGRATION);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  it('adds reviewed searchable chunks, token generation and versioned atomic-save RPCs without RLS reads', async () => {
    const columns = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'company_knowledge_item_chunks'`);
    expect(columns.rows.map((row) => row.column_name)).toEqual(expect.arrayContaining(['content', 'reviewed', 'search_tokens', 'company_id', 'item_id']));
    const rls = await db.query<{ rowsecurity: boolean }>(`SELECT relrowsecurity AS rowsecurity FROM pg_class WHERE oid='public.company_knowledge_item_chunks'::regclass`);
    expect(rls.rows[0].rowsecurity).toBe(true);
    const publicSelect = await db.query<{ allowed: boolean }>(`SELECT has_table_privilege('authenticated', 'public.company_knowledge_item_chunks', 'SELECT') AS allowed`);
    expect(publicSelect.rows[0].allowed).toBe(false);

    await db.exec(`SET ROLE service_role;
      INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, approval_status, created_by)
      VALUES ('${COMPANY}', 'journal-growth', 'official_policy', '株式会社ジャーナル経営方針', '宅配事業を成長させる', 1, current_date - 1, now() + interval '1 year', '架空方針', 'draft', '${ADMIN}');
      INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, reviewed)
      SELECT '${COMPANY}', id, 0, '宅配事業', '新聞配達事業への依存を減らし宅配事業を収益の柱に育てる', true FROM public.company_knowledge_items WHERE topic_key='journal-growth';
      RESET ROLE;`);
    const tokens = await db.query<{ search_tokens: string[] }>(`SELECT search_tokens FROM public.company_knowledge_item_chunks`);
    expect(tokens.rows[0].search_tokens.some((token) => token.includes('宅配'))).toBe(true);
    expect(tokens.rows[0].search_tokens.some((token) => token.includes('事業'))).toBe(true);
    const functions = await db.query<{ proname: string }>(`SELECT proname FROM pg_proc WHERE proname IN ('save_company_knowledge_draft_with_chunks','approve_company_knowledge_item','search_company_knowledge_chunks')`);
    expect(functions.rows.map((row) => row.proname)).toEqual(expect.arrayContaining(['save_company_knowledge_draft_with_chunks','approve_company_knowledge_item','search_company_knowledge_chunks']));
  }, 120_000);
});
