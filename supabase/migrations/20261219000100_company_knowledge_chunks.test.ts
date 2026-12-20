import fs from 'node:fs';
import path from 'node:path';
import { buildKnowledgeChunks, parseCompanyKnowledgeSource } from '@/lib/companyKnowledge/importer';
import { buildCompanyKnowledgeContextBlock } from '@/lib/companyKnowledge/retriever';

type PGliteType = import('@electric-sql/pglite').PGlite;
const BASE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000100_company_knowledge.sql'), 'utf8');
const CHUNKS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261219000100_company_knowledge_chunks.sql'), 'utf8');
const SURVEY_METRICS_MIGRATION = fs.readFileSync(path.join(__dirname, '20261220000100_company_knowledge_survey_metrics.sql'), 'utf8');
const ONE_STEP_APPROVAL_MIGRATION = fs.readFileSync(path.join(__dirname, '20261221000100_company_knowledge_one_step_approval.sql'), 'utf8');
const LEGACY_TOPIC_SCOPE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261222000100_company_knowledge_legacy_material_topic_scope.sql'), 'utf8');
const ADMIN_SURVEY_CONTEXT_MIGRATION = fs.readFileSync(path.join(__dirname, '20261223000100_company_knowledge_admin_scope_survey_context.sql'), 'utf8');
const EMPLOYEE_SHARING_MIGRATION = fs.readFileSync(path.join(__dirname, '20261224000100_company_knowledge_employee_sharing.sql'), 'utf8');
const PARSE_COVERAGE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261225000100_company_knowledge_parse_coverage.sql'), 'utf8');
const MIGRATION_PRECHECK = fs.readFileSync(path.join(__dirname, '../manual/20261221_company_knowledge_precheck.sql'), 'utf8');
const EMPLOYEE_SHARING_POSTCHECK = fs.readFileSync(path.join(__dirname, '../manual/20261224_company_knowledge_employee_sharing_postcheck.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY = '11111111-1111-4111-8111-111111111111';
const PDF_FIXTURE_COMPANY = '22222222-2222-4222-8222-222222222222';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type FixturePdfDocument = {
  on(event: 'data', listener: (chunk: Buffer) => void): void;
  on(event: 'end', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  registerFont(name: string, filePath: string): FixturePdfDocument;
  addPage(options: { size: string }): FixturePdfDocument;
  font(name: string): FixturePdfDocument;
  fontSize(size: number): FixturePdfDocument;
  text(value: string): FixturePdfDocument;
  end(): void;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FixturePDF = require('pdfkit') as new (options: { autoFirstPage: boolean; compress: boolean }) => FixturePdfDocument;

async function make31PageJapanesePolicyPdf(): Promise<Buffer> {
  const document = new FixturePDF({ autoFirstPage: false, compress: false });
  const data: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk) => data.push(chunk));
    document.on('end', () => resolve(Buffer.concat(data)));
    document.on('error', reject);
  });
  document.registerFont('NotoSansJP', path.join(process.cwd(), 'public/fonts/NotoSansJP-Regular.ttf'));
  for (let page = 1; page <= 31; page += 1) {
    const text = page === 26
      ? '第26頁 固有施策コード P26-施工条件確認。受注前の施工条件と採算を確認する。'
      : page === 31
        ? '第31頁 固有施策コード P31-部署横断レビュー。営業・設計・制作の連携レビューを月次で実施する。'
        : `第${page}頁 架空の経営方針本文です。`;
    document.addPage({ size: 'A4' }).font('NotoSansJP').fontSize(12).text(text);
  }
  document.end();
  return result;
}

describeDb('company knowledge chunks migration', () => {
  let db: PGliteType;
  let legacyPrecheck: Array<{ check_name: string; affected_rows: number }> = [];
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
    await db.exec(`
      INSERT INTO public.company_knowledge_items(company_id,topic_key,kind,title,summary,version_no,effective_from,expires_at,source_label,audience_roles,target_job_titles,target_grades,created_by,approval_status,approved_by,approved_at)
      VALUES ('${COMPANY}','legacy-evaluation-approved','evaluation_criteria','旧評価基準','旧データ',1,current_date,now()+interval '1 year','旧資料',ARRAY['manager'],'{経営企画}','{}','${ADMIN}','approved','${ADMIN}',now());
      INSERT INTO public.company_knowledge_items(company_id,topic_key,kind,title,summary,version_no,effective_from,expires_at,source_label,audience_roles,target_job_titles,target_grades,created_by)
      VALUES ('${COMPANY}','legacy-evaluation-draft','evaluation_criteria','旧評価下書き','旧データ',1,current_date,now()+interval '1 year','旧資料',ARRAY['admin'],'{営業職}','{}','${ADMIN}');
      INSERT INTO public.company_knowledge_items(company_id,topic_key,kind,title,summary,version_no,effective_from,expires_at,source_label,audience_roles,target_job_titles,target_grades,created_by,approval_status,approved_by,approved_at,survey_name,survey_period_from,survey_questions,target_population,population_count,response_count,usage_scope,survey_metrics)
      VALUES ('${COMPANY}','legacy-survey-null-metrics','survey_summary','旧調査','旧集計',1,current_date,now()+interval '1 year','旧資料',ARRAY['admin'],'{}','{}','${ADMIN}','approved','${ADMIN}',now(),'旧調査','2026-01-01','["Q1"]','社員',20,15,'組織分析',NULL);
      INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed)
      VALUES ('${COMPANY}',(SELECT id FROM public.company_knowledge_items WHERE topic_key='legacy-evaluation-approved'),0,'評価項目','旧チャンク','legacy.pdf:p2',true);
    `);
    legacyPrecheck = (await db.query<{ check_name: string; affected_rows: number }>(MIGRATION_PRECHECK)).rows;
    await db.exec(ONE_STEP_APPROVAL_MIGRATION);
    await db.exec(LEGACY_TOPIC_SCOPE_MIGRATION);
    await db.exec(ADMIN_SURVEY_CONTEXT_MIGRATION);
    await db.exec(EMPLOYEE_SHARING_MIGRATION);
    await db.exec(PARSE_COVERAGE_MIGRATION);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  it('keeps legacy parse coverage unknown and lets service_role record partial coverage only on drafts', async () => {
    const legacy = await db.query<{ parse_status: string }>(`SELECT parse_status FROM public.company_knowledge_items WHERE company_id='${COMPANY}' ORDER BY topic_key`);
    expect(legacy.rows.length).toBeGreaterThanOrEqual(3);
    expect(legacy.rows.every((row) => row.parse_status === 'unknown')).toBe(true);
    await db.exec(`SET ROLE service_role;
      SELECT public.set_company_knowledge_parse_coverage('${ADMIN}','${COMPANY}',
        (SELECT id FROM public.company_knowledge_items WHERE topic_key='legacy-evaluation-draft'), 'partial', ARRAY['PDFは先頭40ページまで解析しました。']);
      RESET ROLE;`);
    const saved = await db.query<{ parse_status: string; parse_warnings: string[] }>(`SELECT parse_status,parse_warnings FROM public.company_knowledge_items WHERE topic_key='legacy-evaluation-draft'`);
    expect(saved.rows[0]).toEqual({ parse_status: 'partial', parse_warnings: ['PDFは先頭40ページまで解析しました。'] });
    const approved = await db.query<{ parse_status: string }>(`SELECT parse_status FROM public.company_knowledge_items WHERE topic_key='legacy-evaluation-approved'`);
    expect(approved.rows[0].parse_status).toBe('unknown');
    const privileges = await db.query<{ anon_exec: boolean; auth_exec: boolean; service_exec: boolean }>(`SELECT has_function_privilege('anon','public.set_company_knowledge_parse_coverage(uuid,uuid,uuid,text,text[])','EXECUTE') anon_exec, has_function_privilege('authenticated','public.set_company_knowledge_parse_coverage(uuid,uuid,uuid,text,text[])','EXECUTE') auth_exec, has_function_privilege('service_role','public.set_company_knowledge_parse_coverage(uuid,uuid,uuid,text,text[])','EXECUTE') service_exec`);
    expect(privileges.rows[0]).toEqual({ anon_exec: false, auth_exec: false, service_exec: true });
  });

  it('applies over legacy approved, draft, null-metrics survey, and reviewed chunk rows without modifying them', async () => {
    expect(legacyPrecheck.find((check) => check.check_name === 'existing_survey_metrics_null')?.affected_rows).toBe(1);
    expect(legacyPrecheck.find((check) => check.check_name === 'survey_metrics_null_and_legacy_aggregate_incomplete')?.affected_rows).toBe(0);
    const rows = await db.query<{ topic_key: string; approval_status: string; survey_metrics: unknown; target_job_titles: string[]; audience_roles: string[] }>(`
      SELECT topic_key, approval_status, survey_metrics, target_job_titles, audience_roles FROM public.company_knowledge_items WHERE topic_key LIKE 'legacy-%' ORDER BY topic_key
    `);
    expect(rows.rows).toHaveLength(3);
    expect(rows.rows.find((row) => row.topic_key === 'legacy-evaluation-approved')).toMatchObject({ approval_status: 'approved', target_job_titles: ['経営企画'], audience_roles: ['manager'] });
    expect(rows.rows.find((row) => row.topic_key === 'legacy-evaluation-draft')).toMatchObject({ approval_status: 'draft', target_job_titles: ['営業職'], audience_roles: ['admin'] });
    expect(rows.rows.find((row) => row.topic_key === 'legacy-survey-null-metrics')).toMatchObject({ approval_status: 'approved', survey_metrics: null });
    const legacyChunk = await db.query<{ reviewed: boolean; auto_safety_status: string }>(`SELECT reviewed, auto_safety_status FROM public.company_knowledge_item_chunks WHERE source_ref='legacy.pdf:p2'`);
    expect(legacyChunk.rows).toEqual([{ reviewed: true, auto_safety_status: 'pending' }]);
    const postcheck = await db.query<{ check_name: string; value: number }>(EMPLOYEE_SHARING_POSTCHECK);
    expect(postcheck.rows.find((check) => check.check_name === 'evaluation_target_gate_removed')?.value).toBe(1);
    expect(postcheck.rows.find((check) => check.check_name === 'survey_constraints_present')?.value).toBe(2);
    expect(postcheck.rows.find((check) => check.check_name === 'search_function_service_role_only')?.value).toBe(1);
    expect(postcheck.rows.find((check) => check.check_name === 'search_function_shared_kinds_ignore_targets')?.value).toBe(1);
  });

  it('adds reviewed searchable chunks, token generation and versioned atomic-save RPCs without RLS reads', async () => {
    const columns = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'company_knowledge_item_chunks'`);
    expect(columns.rows.map((row) => row.column_name)).toEqual(expect.arrayContaining(['content', 'reviewed', 'auto_safety_status', 'search_tokens', 'company_id', 'item_id']));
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
    const tokens = await db.query<{ search_tokens: string[] }>(`SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE source_ref=''`);
    expect(tokens.rows[0].search_tokens.some((token) => token.includes('宅配'))).toBe(true);
    expect(tokens.rows[0].search_tokens.some((token) => token.includes('事業'))).toBe(true);
    const functions = await db.query<{ proname: string }>(`SELECT proname FROM pg_proc WHERE proname IN ('save_company_knowledge_draft_with_chunks','approve_company_knowledge_item','search_company_knowledge_chunks')`);
    expect(functions.rows.map((row) => row.proname)).toEqual(expect.arrayContaining(['save_company_knowledge_draft_with_chunks','approve_company_knowledge_item','search_company_knowledge_chunks']));
  }, 120_000);

  it('persists safe structured survey metrics and all bounded chunks atomically for later admin draft reload', async () => {
    const metrics = { metrics: { dataRowCount: 200, freeTextQuestions: [{ question: '新規事業への挑戦', validAnswers: 180, withheld: false, themes: [{ theme: '評価への不満', count: 54, percentage: 30 }], unclassifiedCount: 2 }], numericQuestions: [{ question: '仕事の負担', count: 200, mean: 3.2, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 10, '2': 30, '3': 60, '4': 70, '5': 30 }, suggestedDirection: 'higher_negative', direction: 'higher_negative', directionConfirmed: true, favorablePercentage: 20, unfavorablePercentage: 50 }] }, generalizedTopics: '新規事業評価を見直す論点。', excludedChunkKeys: ['survey:free:0'] };
    const item = { topic_key: 'journal-survey', kind: 'survey_summary', title: '架空調査', summary: '架空の集計', version_no: 1, effective_from: new Date().toISOString().slice(0, 10), expires_at: new Date(Date.now() + 365 * 86400000).toISOString(), source_label: '架空資料', audience_roles: ['admin'], target_job_titles: [], target_grades: [], survey_name: '架空調査', survey_period_from: '2026-01-01', survey_period_until: '2026-01-31', survey_questions: ['新規事業への挑戦', '仕事の負担'], target_population: '全社員', population_count: 250, response_count: 200, usage_scope: '架空検証', survey_metrics: metrics };
    const chunks = [
      { heading: '調査概要', content: '調査概要と出所', sourceRef: 'survey:overview', autoSafetyStatus: 'safe' },
      { heading: '自由記述', content: 'テーマ: 評価への不満 54/180件', sourceRef: 'survey:free:0', autoSafetyStatus: 'safe' },
      { heading: '数値設問', content: '肯定率 20%、否定率 50%', sourceRef: 'survey:numeric:0', autoSafetyStatus: 'safe' },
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
      { heading: '調査概要', content: '調査概要と出所', sourceRef: 'survey:overview', autoSafetyStatus: 'safe' },
      { heading: '数値設問', content: '宅配事業への挑戦の集計。テーマ54件、分母180件。', sourceRef: 'survey:free:0', autoSafetyStatus: 'safe' },
      { heading: '数値設問', content: '仕事の負担の数値集計', sourceRef: 'survey:numeric:0', autoSafetyStatus: 'safe' },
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

  it('carries unique page 26 and final-page facts from a generated Japanese PDF into the approved RPC search context', async () => {
    await db.exec(`INSERT INTO public.companies(id) VALUES ('${PDF_FIXTURE_COMPANY}'); INSERT INTO public.company_members(company_id,user_id,role) VALUES ('${PDF_FIXTURE_COMPANY}','${ADMIN}','admin');`);
    const binary = await make31PageJapanesePolicyPdf();
    const parsed = await parseCompanyKnowledgeSource({ filename: '架空経営方針31頁.pdf', mimeType: 'application/pdf', buffer: binary, sourceKind: 'official_policy' });
    const sourceChunks = buildKnowledgeChunks(parsed.sourceRefs.map((ref) => ({ heading: ref.label, text: ref.text, sourceRef: ref.label })));
    expect(parsed.coverageStatus).toBe('complete');
    expect(sourceChunks.some((chunk) => chunk.sourceRef === 'p.26' && chunk.content.includes('P26-施工条件確認'))).toBe(true);
    expect(sourceChunks.some((chunk) => chunk.sourceRef === 'p.31' && chunk.content.includes('P31-部署横断レビュー'))).toBe(true);

    const item = {
      topic_key: 'fictional-31-page-policy', kind: 'official_policy', title: '架空経営方針31頁',
      summary: '受注前に施工条件と採算を確認し、部署横断レビューを毎月行います。', version_no: 1,
      effective_from: new Date().toISOString().slice(0, 10), expires_at: new Date(Date.now() + 365 * 86400000).toISOString(),
      source_label: '架空PDF', audience_roles: ['admin', 'manager', 'member'], target_job_titles: [], target_grades: [],
    };
    const safeChunks = sourceChunks.map((chunk) => ({ ...chunk, autoSafetyStatus: 'safe' }));
    const saved = await db.query<{ item_id: string; content_version: number }>(
      'SELECT * FROM public.save_company_knowledge_draft_with_chunks($1,$2,NULL,NULL,$3::jsonb,$4::jsonb,false)',
      [ADMIN, PDF_FIXTURE_COMPANY, JSON.stringify(item), JSON.stringify(safeChunks)],
    );
    await db.query('SELECT public.approve_company_knowledge_item($1,$2,$3,$4)', [ADMIN, PDF_FIXTURE_COMPANY, saved.rows[0].item_id, saved.rows[0].content_version]);

    const contextHits = [] as Array<{ chunk: { docId: string; title: string; chunkId: string; content: string; tokensApprox: number; headings: string[] }; score: number; reasons: string[] }>;
    for (const sourceRef of ['p.26', 'p.31']) {
      const tokens = await db.query<{ search_tokens: string[] }>(
        'SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref=$2',
        [saved.rows[0].item_id, sourceRef],
      );
      const found = await db.query<{ item_id: string; kind: string; title: string; chunk_id: string; heading: string; content: string; source_ref: string }>(
        "SELECT item_id,kind,title,chunk_id,heading,content,source_ref FROM public.search_company_knowledge_chunks($1,'member',NULL,NULL,false,$2::text[],100) WHERE item_id=$3 AND source_ref=$4",
        [PDF_FIXTURE_COMPANY, tokens.rows[0].search_tokens, saved.rows[0].item_id, sourceRef],
      );
      expect(found.rows).toHaveLength(1);
      const row = found.rows[0];
      contextHits.push({
        chunk: { docId: `company:${row.kind}:${row.item_id}`, title: `会社の正式方針：${row.title}（${row.heading}）`, chunkId: row.chunk_id,
          content: `分類: 会社の正式方針\n資料箇所: ${row.source_ref}\n区分: ${row.heading}\n${row.content}`, tokensApprox: Math.ceil(row.content.length / 3.5), headings: [row.title, row.heading] },
        score: 1, reasons: [],
      });
    }
    const promptContext = buildCompanyKnowledgeContextBlock(contextHits);
    expect(promptContext).toContain('p.26');
    expect(promptContext).toContain('P26-施工条件確認');
    expect(promptContext).toContain('p.31');
    expect(promptContext).toContain('P31-部署横断レビュー');
  }, 120_000);

  it('approves the parent without auto-reviewing details and accepts unknown optional survey metadata', async () => {
    const saved = await db.query<{ item_id: string; content_version: number }>(`
      SELECT * FROM public.save_company_knowledge_draft_with_chunks(
        $1, $2, NULL, NULL,
        '{"topic_key":"one-step","kind":"survey_summary","title":"架空調査","summary":"主要内容","version_no":1,"effective_from":null,"expires_at":"2099-01-01T00:00:00Z","source_label":"架空資料","audience_roles":["admin"],"target_job_titles":[],"target_grades":[],"survey_metrics":{"metrics":{"dataRowCount":0,"numericQuestions":[{"question":"設問","count":0,"mean":0,"scale":null,"scaleMin":null,"scaleMax":null,"distribution":{},"suggestedDirection":"unknown","direction":"unknown","directionConfirmed":false,"favorablePercentage":null,"unfavorablePercentage":null}],"freeTextQuestions":[]},"generalizedTopics":"","excludedChunkKeys":[]}}'::jsonb,
        '[{"heading":"自動安全検査済み詳細","content":"平均値と評価分布","sourceRef":"source.1","autoSafetyStatus":"safe"}]'::jsonb,
        false
      )
    `, [ADMIN, COMPANY]);
    expect(saved.rows).toHaveLength(1);
    await db.query(`SELECT public.approve_company_knowledge_item($1, $2, $3, $4)`, [ADMIN, COMPANY, saved.rows[0].item_id, saved.rows[0].content_version]);
    const row = await db.query<{ approval_status: string; effective_from: string | null; reviewed: boolean; auto_safety_status: string; source_ref: string }>(`
      SELECT item.approval_status, item.effective_from, chunk.reviewed, chunk.auto_safety_status, chunk.source_ref
      FROM public.company_knowledge_items item JOIN public.company_knowledge_item_chunks chunk ON chunk.item_id=item.id
      WHERE item.id=$1
    `, [saved.rows[0].item_id]);
    expect(row.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ approval_status: 'approved', effective_from: null, reviewed: true, source_ref: '__approved_summary__' }),
      expect.objectContaining({ approval_status: 'approved', effective_from: null, reviewed: false, auto_safety_status: 'safe', source_ref: 'source.1' }),
    ]));
    const detailTokens = await db.query<{ search_tokens: string[] }>(`SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref='source.1'`, [saved.rows[0].item_id]);
    const hits = await db.query<{ source_ref: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,$2::text[],20) WHERE item_id=$3`, [COMPANY, detailTokens.rows[0].search_tokens, saved.rows[0].item_id]);
    expect(hits.rows.some((row) => row.source_ref === 'source.1')).toBe(true);
    const outOfScope = await db.query(`SELECT * FROM public.search_company_knowledge_chunks($1,'member',NULL,NULL,false,$2::text[],20)`, [COMPANY, detailTokens.rows[0].search_tokens]);
    expect(outOfScope.rows).toHaveLength(0);
    await db.query(`UPDATE public.company_knowledge_item_chunks SET reviewed=true, auto_safety_status='held' WHERE item_id=$1 AND source_ref='source.1'`, [saved.rows[0].item_id]);
    const heldEvenWhenReviewed = await db.query<{ source_ref: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,$2::text[],20) WHERE item_id=$3`, [COMPANY, detailTokens.rows[0].search_tokens, saved.rows[0].item_id]);
    expect(heldEvenWhenReviewed.rows.some((row) => row.source_ref === 'source.1')).toBe(false);
    await db.query(`UPDATE public.company_knowledge_item_chunks SET auto_safety_status='safe' WHERE item_id=$1 AND source_ref='source.1'`, [saved.rows[0].item_id]);
    const reScreenedSafe = await db.query<{ source_ref: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,$2::text[],20) WHERE item_id=$3`, [COMPANY, detailTokens.rows[0].search_tokens, saved.rows[0].item_id]);
    expect(reScreenedSafe.rows.some((row) => row.source_ref === 'source.1')).toBe(true);
  });

  it('enforces targeting and aggregate-only constraints and searches policy, evaluation, and survey facts by audience', async () => {
    await db.exec('SET ROLE service_role');
    await db.exec(`INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, audience_roles, target_job_titles, target_grades, created_by)
      VALUES ('${COMPANY}','eval-no-target','evaluation_criteria','評価基準','項目を評価',1,current_date,now()+interval '1 year','架空',ARRAY['admin','manager','member'],'{}','{}','${ADMIN}')`);
    await expect(db.exec(`INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, audience_roles, target_job_titles, target_grades, created_by)
      VALUES ('${COMPANY}','survey-no-metrics','survey_summary','未集計調査','表だけ',1,current_date,now()+interval '1 year','架空',ARRAY['admin'],'{}','{}','${ADMIN}')`)).rejects.toThrow();
    await db.exec('RESET ROLE');

    const documents = [
      { topic_key: 'cross-policy', kind: 'official_policy', title: '経営方針', summary: '新規事業の売上目標を10%成長とする。', source_label: '方針書', audience_roles: ['admin','manager','member'], target_job_titles: [], target_grades: [] },
      { topic_key: 'cross-evaluation', kind: 'evaluation_criteria', title: '人事評価基準', summary: '顧客課題の把握を評価項目とする。', source_label: '評価規程', audience_roles: ['admin','manager','member'], target_job_titles: ['経営企画'], target_grades: [] },
      { topic_key: 'cross-survey', kind: 'survey_summary', title: '社員アンケート', summary: 'Q1の平均値は4.2。', source_label: '集計表', audience_roles: ['admin','manager','member'], target_job_titles: [], target_grades: [], survey_metrics: { metrics: { dataRowCount: 25, numericQuestions: [{ question: 'Q1', count: 25, mean: 4.2, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 0, '2': 1, '3': 3, '4': 10, '5': 11 }, suggestedDirection: 'unknown', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null }], freeTextQuestions: [] }, generalizedTopics: '', excludedChunkKeys: [] } },
    ];
    const itemIds: string[] = [];
    for (const [index, document] of documents.entries()) {
      const chunks = [{ heading: document.title, content: document.summary, sourceRef: `fixture.${index + 1}`, autoSafetyStatus: 'safe' }];
      const saved = await db.query<{ item_id: string; content_version: number }>('SELECT * FROM public.save_company_knowledge_draft_with_chunks($1,$2,NULL,NULL,$3::jsonb,$4::jsonb,false)', [ADMIN, COMPANY,
        JSON.stringify({ version_no: 1, effective_from: null, expires_at: '2099-01-01T00:00:00Z', ...document }), JSON.stringify(chunks)]);
      itemIds.push(saved.rows[0].item_id);
      await db.query('SELECT public.approve_company_knowledge_item($1,$2,$3,$4)', [ADMIN, COMPANY, saved.rows[0].item_id, saved.rows[0].content_version]);
    }
    for (const [index, [role, job, kind]] of ([['admin', null, 'official_policy'], ['manager', '経営企画', 'evaluation_criteria'], ['manager', null, 'survey_summary']] as const).entries()) {
      const tokenResult = await db.query<{ search_tokens: string[] }>('SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref=$2', [itemIds[index], `fixture.${index + 1}`]);
      const result = await db.query<{ item_id: string; kind: string }>('SELECT item_id, kind FROM public.search_company_knowledge_chunks($1,$2,$3,NULL,$4,$5::text[],20)', [COMPANY, role, job, Boolean(job), tokenResult.rows[0].search_tokens]);
      expect(result.rows.some((row) => row.item_id === itemIds[index] && row.kind === kind)).toBe(true);
    }
    const evalTokens = await db.query<{ search_tokens: string[] }>('SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref=\'fixture.2\'', [itemIds[1]]);
    const mismatchedTarget = await db.query<{ item_id: string }>('SELECT item_id FROM public.search_company_knowledge_chunks($1,\'manager\',\'総務人事部\',NULL,true,$2::text[],20)', [COMPANY, evalTokens.rows[0].search_tokens]);
    expect(mismatchedTarget.rows.some((row) => row.item_id === itemIds[1])).toBe(true);
    const unverifiedMember = await db.query<{ item_id: string }>("SELECT item_id FROM public.search_company_knowledge_chunks($1,'member',NULL,NULL,false,$2::text[],20)", [COMPANY, evalTokens.rows[0].search_tokens]);
    expect(unverifiedMember.rows.some((row) => row.item_id === itemIds[1])).toBe(true);
    const adminTargetException = await db.query<{ item_id: string }>("SELECT item_id FROM public.search_company_knowledge_chunks($1,'admin','一般職',NULL,false,$2::text[],20)", [COMPANY, evalTokens.rows[0].search_tokens]);
    expect(adminTargetException.rows.some((row) => row.item_id === itemIds[1])).toBe(true);
    const surveyTokens = await db.query<{ search_tokens: string[] }>('SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1 AND source_ref=\'fixture.3\'', [itemIds[2]]);
    const surveyResult = await db.query<{ survey_metrics: unknown }>("SELECT survey_metrics FROM public.search_company_knowledge_chunks($1,'admin',NULL,NULL,false,$2::text[],20) WHERE item_id=$3", [COMPANY, surveyTokens.rows[0].search_tokens, itemIds[2]]);
    expect(surveyResult.rows[0].survey_metrics).toEqual(documents[2].survey_metrics);
  }, 120_000);

  it('keeps company, approval, expiry, revocation, audience, and held filters in the employee-sharing RPC', async () => {
    const cases = [
      { topic: 'guard-draft', status: 'draft', approvedAt: null, revokedAt: null, expiresAt: '2099-01-01T00:00:00Z', roles: ['admin', 'manager', 'member'] },
      { topic: 'guard-expired', status: 'approved', approvedAt: new Date().toISOString(), revokedAt: null, expiresAt: '2000-01-01T00:00:00Z', roles: ['admin', 'manager', 'member'] },
      { topic: 'guard-revoked', status: 'revoked', approvedAt: new Date().toISOString(), revokedAt: new Date().toISOString(), expiresAt: '2099-01-01T00:00:00Z', roles: ['admin', 'manager', 'member'] },
      { topic: 'guard-private', status: 'approved', approvedAt: new Date().toISOString(), revokedAt: null, expiresAt: '2099-01-01T00:00:00Z', roles: ['admin'] },
    ];
    const ids: string[] = [];
    for (const entry of cases) {
      const saved = await db.query<{ id: string }>(`INSERT INTO public.company_knowledge_items(company_id,topic_key,kind,title,summary,version_no,effective_from,expires_at,source_label,audience_roles,target_job_titles,target_grades,created_by,approval_status,approved_by,approved_at,revoked_at)
        VALUES ($1::uuid,$2::text,'official_policy','Guard fixture','共有テスト語句',1,current_date,$3::timestamptz,'fixture',$4::text[],'{}','{}',$5::uuid,$6::text,CASE WHEN $6::text='approved' THEN $5::uuid ELSE NULL::uuid END,$7::timestamptz,$8::timestamptz) RETURNING id`, [COMPANY, entry.topic, entry.expiresAt, entry.roles, ADMIN, entry.status, entry.approvedAt, entry.revokedAt]);
      ids.push(saved.rows[0].id);
      await db.query(`INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed,auto_safety_status) VALUES ($1,$2,0,'Guard fixture','共有テスト語句','guard',false,'safe')`, [COMPANY, saved.rows[0].id]);
    }
    const tokenRow = await db.query<{ search_tokens: string[] }>('SELECT search_tokens FROM public.company_knowledge_item_chunks WHERE item_id=$1', [ids[0]]);
    const memberHits = await db.query<{ item_id: string }>("SELECT item_id FROM public.search_company_knowledge_chunks($1,'member',NULL,NULL,false,$2::text[],100)", [COMPANY, tokenRow.rows[0].search_tokens]);
    expect(memberHits.rows.map((row) => row.item_id)).toEqual([]);
    const wrongCompanyHits = await db.query("SELECT * FROM public.search_company_knowledge_chunks('22222222-2222-4222-8222-222222222222','admin',NULL,NULL,false,$1::text[],100)", [tokenRow.rows[0].search_tokens]);
    expect(wrongCompanyHits.rows).toHaveLength(0);
  }, 120_000);

  it('keeps distinct legacy Japanese documents sharing the fallback material topic searchable', async () => {
    const documents = [
      { kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', summary: '成果50点、業務遂行30点、共通貢献20点。', versionNo: 2, metrics: null, target: ['営業職'] },
      { kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', summary: '旧版の評価点。', versionNo: 1, metrics: null, target: ['営業職'] },
      { kind: 'official_policy', title: '経営方針と重点施策', summary: '受注前の施工条件確認、受注採算モニタリング、BIM連携拡大。', versionNo: 3, metrics: null, target: [] },
      { kind: 'survey_summary', title: '受注前の連携・採算アンケート集計', summary: '方針納得度4.12、連携実感2.68、評価反映実感2.64。', versionNo: 4, metrics: { metrics: { dataRowCount: 25, numericQuestions: [{ question: '連携実感', count: 25, mean: 2.68, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 0, '2': 10, '3': 10, '4': 5, '5': 0 }, suggestedDirection: 'unknown', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null }], freeTextQuestions: [] }, generalizedTopics: '', excludedChunkKeys: [] }, target: [] },
    ] as const;
    const itemIds: string[] = [];
    await db.exec('ALTER TABLE public.company_knowledge_items DISABLE TRIGGER company_knowledge_prevent_overlapping_approved_versions');
    for (const [index, document] of documents.entries()) {
      const inserted = await db.query<{ id: string }>(`
        INSERT INTO public.company_knowledge_items(company_id,topic_key,kind,title,summary,version_no,effective_from,expires_at,source_label,audience_roles,target_job_titles,target_grades,created_by,approval_status,approved_by,approved_at,survey_metrics)
        VALUES ($1,'material',$2,$3,$4,$5,current_date,now()+interval '1 year','架空資料',ARRAY['admin'],$6::text[],'{}',$7,'approved',$7,now(),$8::jsonb) RETURNING id
      `, [COMPANY, document.kind, document.title, document.summary, document.versionNo, document.target, ADMIN, document.metrics ? JSON.stringify(document.metrics) : null]);
      itemIds.push(inserted.rows[0].id);
      await db.query(`INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed,auto_safety_status)
        VALUES ($1,$2,0,$3,$4,$5,true,'safe')`, [COMPANY, inserted.rows[0].id, document.title, document.summary, `fixture.${index + 1}`]);
    }
    await db.exec('ALTER TABLE public.company_knowledge_items ENABLE TRIGGER company_knowledge_prevent_overlapping_approved_versions');
    const fixtureTokens = await db.query<{ tokens: string[] }>(`
      SELECT array_agg(DISTINCT token) AS tokens
      FROM public.company_knowledge_item_chunks chunk, unnest(chunk.search_tokens) AS token
      WHERE chunk.item_id = ANY($1::uuid[])
    `, [itemIds]);
    const hits = await db.query<{ item_id: string; kind: string }>(`
      SELECT item_id, kind FROM public.search_company_knowledge_chunks($1,'admin','営業職',NULL,true,$2::text[],100)
    `, [COMPANY, fixtureTokens.rows[0].tokens]);
    const fixtureHits = hits.rows.filter((hit) => itemIds.includes(hit.item_id));
    expect(new Set(fixtureHits.map((hit) => hit.item_id))).toEqual(new Set([itemIds[0], itemIds[2], itemIds[3]]));
    expect(fixtureHits.map((hit) => hit.kind).sort()).toEqual(['evaluation_criteria', 'official_policy', 'survey_summary']);
  }, 120_000);
});
