import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const BASE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000100_company_knowledge.sql'), 'utf8');
const CHUNKS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261219000100_company_knowledge_chunks.sql'), 'utf8');
const SURVEY_METRICS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261220000100_company_knowledge_survey_metrics.sql'), 'utf8');
const ONE_STEP_APPROVAL_MIGRATION = fs.readFileSync(path.join(__dirname, '20261221000100_company_knowledge_one_step_approval.sql'), 'utf8');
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
    await db.exec(SURVEY_METRICS_MIGRATION);
    await db.exec(ONE_STEP_APPROVAL_MIGRATION);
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

  it('persists safe structured survey metrics and all bounded chunks atomically for later admin draft reload', async () => {
    const metrics = { metrics: { dataRowCount: 200, freeTextQuestions: [{ question: '新規事業への挑戦', validAnswers: 180, withheld: false, themes: [{ theme: '評価への不満', count: 54, percentage: 30 }], unclassifiedCount: 2 }], numericQuestions: [{ question: '仕事の負担', count: 200, mean: 3.2, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 10, '2': 30, '3': 60, '4': 70, '5': 30 }, suggestedDirection: 'higher_negative', direction: 'higher_negative', directionConfirmed: true, favorablePercentage: 20, unfavorablePercentage: 50 }] }, generalizedTopics: '新規事業評価を見直す論点。', excludedChunkKeys: ['survey:free:0'] };
    const item = { topic_key: 'journal-survey', kind: 'survey_summary', title: '架空調査', summary: '架空の集計', version_no: 1, effective_from: new Date().toISOString().slice(0, 10), expires_at: new Date(Date.now() + 365 * 86400000).toISOString(), source_label: '架空資料', audience_roles: ['admin'], target_job_titles: [], target_grades: [], survey_name: '架空調査', survey_period_from: '2026-01-01', survey_period_until: '2026-01-31', survey_questions: ['新規事業への挑戦', '仕事の負担'], target_population: '全社員', population_count: 250, response_count: 200, usage_scope: '架空検証', survey_metrics: metrics };
    const chunks = [
      { heading: '調査概要', content: '調査概要と出所', sourceRef: 'survey:overview' },
      { heading: '自由記述', content: 'テーマ: 評価への不満 54/180件', sourceRef: 'survey:free:0' },
      { heading: '数値設問', content: '肯定率 20%、否定率 50%', sourceRef: 'survey:numeric:0' },
    ];
    await db.query(`SELECT * FROM public.save_company_knowledge_draft_with_chunks($1, $2, NULL, NULL, $3::jsonb, $4::jsonb, true)`, [ADMIN, COMPANY, JSON.stringify(item), JSON.stringify(chunks)]);
    const saved = await db.query<{ id: string; survey_metrics: typeof metrics; content_version: number }>(`SELECT id, survey_metrics, content_version FROM public.company_knowledge_items WHERE topic_key='journal-survey'`);
    expect(saved.rows[0]).toMatchObject({ survey_metrics: metrics, content_version: 1 });
    const stored = await db.query<{ source_ref: string; content: string; reviewed: boolean }>(`SELECT source_ref, content, reviewed FROM public.company_knowledge_item_chunks WHERE item_id=(SELECT id FROM public.company_knowledge_items WHERE topic_key='journal-survey') ORDER BY chunk_no`);
    expect(stored.rows).toHaveLength(4);
    expect(stored.rows.map((row) => row.source_ref)).toEqual(['__approved_summary__', 'survey:overview', 'survey:free:0', 'survey:numeric:0']);
    expect(stored.rows.every((row) => row.reviewed)).toBe(true);
    expect(stored.rows.some((row) => row.content.includes('54/180件'))).toBe(true);

    const revisedItem = { ...item, survey_name: '架空調査（再編集）', response_count: 190 };
    const revisedChunks = [
      { heading: '調査概要', content: '調査概要と出所', sourceRef: 'survey:overview' },
      { heading: '数値設問', content: '宅配事業への挑戦の集計。テーマ54件、分母180件。', sourceRef: 'survey:free:0' },
      { heading: '数値設問', content: '仕事の負担の数値集計', sourceRef: 'survey:numeric:0' },
    ];
    const updated = await db.query<{ item_id: string; content_version: number }>(`SELECT * FROM public.save_company_knowledge_draft_with_chunks($1, $2, $3, 1, $4::jsonb, $5::jsonb, true)`, [ADMIN, COMPANY, saved.rows[0].id, JSON.stringify(revisedItem), JSON.stringify(revisedChunks)]);
    expect(updated.rows[0].content_version).toBe(2);
    const afterEdit = await db.query<{ survey_name: string; response_count: number; survey_metrics: typeof metrics; chunk_count: number }>(`SELECT item.survey_name, item.response_count, item.survey_metrics, count(chunk.id)::int AS chunk_count FROM public.company_knowledge_items item LEFT JOIN public.company_knowledge_item_chunks chunk ON chunk.item_id=item.id WHERE item.id=$1 GROUP BY item.id`, [saved.rows[0].id]);
    expect(afterEdit.rows[0]).toMatchObject({ survey_name: '架空調査（再編集）', response_count: 190, survey_metrics: metrics, chunk_count: 4 });
    await db.query(`SELECT public.approve_company_knowledge_item($1, $2, $3, 2)`, [ADMIN, COMPANY, saved.rows[0].id]);
    const queryTokens = await db.query<{ search_tokens: string[] }>(`SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref='survey:free:0'`, [saved.rows[0].id]);
    const search = await db.query<{ item_id: string; content: string; survey_name: string }>(`SELECT item_id, content, survey_name FROM public.search_company_knowledge_chunks($1, 'admin', NULL, NULL, false, $2::text[], 100)`, [COMPANY, queryTokens.rows[0].search_tokens.slice(0, 10)]);
    expect(search.rows.length).toBeGreaterThan(0);
    expect(search.rows.some((row) => row.item_id === saved.rows[0].id && row.content.includes('テーマ54件'))).toBe(true);
    expect(search.rows.every((row) => row.survey_name === '架空調査（再編集）')).toBe(true);
  }, 120_000);
  it('approves the parent without auto-reviewing details and accepts unknown optional survey metadata', async () => {
    const saved = await db.query<{ item_id: string; content_version: number }>(`
      SELECT * FROM public.save_company_knowledge_draft_with_chunks(
        $1, $2, NULL, NULL,
        '{"topic_key":"one-step","kind":"survey_summary","title":"架空調査","summary":"主要内容","version_no":1,"effective_from":null,"expires_at":"2099-01-01T00:00:00Z","source_label":"架空資料","audience_roles":["admin"],"target_job_titles":[],"target_grades":[]}'::jsonb,
        '[{"heading":"未確認詳細","content":"レビュー前のメモ","sourceRef":"source.1"}]'::jsonb,
        false
      )
    `, [ADMIN, COMPANY]);
    expect(saved.rows).toHaveLength(1);
    await db.query(`SELECT public.approve_company_knowledge_item($1, $2, $3, $4)`, [ADMIN, COMPANY, saved.rows[0].item_id, saved.rows[0].content_version]);
    const row = await db.query<{ approval_status: string; effective_from: string | null; reviewed: boolean; source_ref: string }>(`
      SELECT item.approval_status, item.effective_from, chunk.reviewed, chunk.source_ref
      FROM public.company_knowledge_items item JOIN public.company_knowledge_item_chunks chunk ON chunk.item_id=item.id
      WHERE item.id=$1
    `, [saved.rows[0].item_id]);
    expect(row.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ approval_status: 'approved', effective_from: null, reviewed: true, source_ref: '__approved_summary__' }),
      expect.objectContaining({ approval_status: 'approved', effective_from: null, reviewed: false, source_ref: 'source.1' }),
    ]));
    const hits = await db.query(`SELECT * FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,ARRAY['レビュー前'],20)`, [COMPANY]);
    expect(hits.rows).toHaveLength(0);
  });
});
