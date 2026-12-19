import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

describeDb('private org-alignment case RLS integration (isolated PGlite)', () => {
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
      INSERT INTO auth.users VALUES ('${OWNER}'), ('${OTHER}'), ('${ADMIN}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY_A}'), ('${COMPANY_B}');
      CREATE TABLE public.company_members (company_id uuid NOT NULL, user_id uuid NOT NULL, role text NOT NULL, PRIMARY KEY(company_id, user_id));
      INSERT INTO public.company_members VALUES ('${COMPANY_A}', '${OWNER}', 'member'), ('${COMPANY_A}', '${OTHER}', 'member'), ('${COMPANY_A}', '${ADMIN}', 'admin'), ('${COMPANY_B}', '${OTHER}', 'member');
      CREATE TABLE public.user_company_profiles (company_id uuid, user_id uuid, job_title text, updated_at timestamptz DEFAULT now(), PRIMARY KEY(company_id, user_id));
      CREATE TABLE public.org_alignment_cases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
        created_by uuid, status text NOT NULL DEFAULT 'generated', situation_text text NOT NULL,
        my_recognition_text text, ideal_text text, expectation_text text, counterparty_type text,
        counterparty_detail text, visibility_mode text NOT NULL, ai_result jsonb, private_alignment_draft jsonb,
        requested_at timestamptz, updated_at timestamptz DEFAULT now(),
        CONSTRAINT org_alignment_cases_visibility_mode_check CHECK (visibility_mode IN ('anonymous','manager_only','named','private')),
        CONSTRAINT org_alignment_cases_private_status_check CHECK (visibility_mode <> 'private' OR status = 'generated')
      );
      CREATE TABLE public.org_alignment_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES public.companies(id),
        case_id uuid NOT NULL REFERENCES public.org_alignment_cases(id) ON DELETE CASCADE,
        requested_by uuid, submitted_summary text NOT NULL, client_request_key text UNIQUE,
        requester_display_name text, requester_department text, created_at timestamptz DEFAULT now()
      );
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user)
      $$;
      CREATE FUNCTION public.fn_is_company_admin(p_company uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = p_company AND user_id = auth.uid() AND role = 'admin')
      $$;
      CREATE FUNCTION public.is_company_member(p_company uuid, p_roles text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = p_company AND user_id = auth.uid() AND role = ANY(p_roles))
      $$;
      GRANT USAGE ON SCHEMA public, auth TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), public.fn_is_company_admin(uuid), public.is_company_member(uuid,text[]) TO authenticated, service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.org_alignment_cases, public.company_members TO authenticated;
      GRANT ALL ON public.org_alignment_cases, public.org_alignment_requests, public.company_members, auth.users TO service_role;
      ALTER TABLE public.org_alignment_cases ENABLE ROW LEVEL SECURITY;
    `);

    // 本番の現行 SELECT（20261204000000 と同じ）。20261202 の管理者閲覧版を置き換えたうえで、0300 を適用する。
    const productionSelectPolicy = `
      DROP POLICY IF EXISTS org_alignment_cases_select_company_scoped ON public.org_alignment_cases;
      CREATE POLICY org_alignment_cases_select_company_scoped ON public.org_alignment_cases
        FOR SELECT TO authenticated
        USING (
          org_alignment_cases.created_by = auth.uid()
          OR EXISTS (
            SELECT 1 FROM public.org_alignment_case_owners o
            WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid()
          )
        );
    `;

    for (const migrationName of [
      '20261218000100_company_knowledge.sql',
      '20261218000200_org_alignment_consented_ai_knowledge.sql',
      '20261202000000_org_alignment_anonymous_owner.sql',
      '20261215000100_org_alignment_private_draft_persistence.sql',
      '20261215000200_org_alignment_private_draft_guards.sql',
      '20261218000300_org_alignment_private_case_guard.sql',
      '20261218000400_org_alignment_consented_content_v2.sql',
      '20261219000100_company_knowledge_chunks.sql',
    ]) {
      if (migrationName === '20261218000300_org_alignment_private_case_guard.sql') await db.exec(productionSelectPolicy);
      await db.exec(fs.readFileSync(path.join(__dirname, migrationName), 'utf8'));
    }
  }, 120_000);
  afterAll(async () => { await db.close(); });

  async function asAuthenticated<T>(userId: string, work: () => Promise<T>): Promise<T> {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false); SELECT set_config('request.jwt.claim.role', 'authenticated', false);`);
    try { return await work(); }
    finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.sub\', \'\', false); SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
  }

  async function asService<T>(work: () => Promise<T>): Promise<T> {
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', false);`);
    try { return await work(); }
    finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
  }

  it('saves parent and chunks atomically, excludes unreviewed chunks, and enforces role and content-version guards', async () => {
    const item = {
      topic_key: 'fixture.remote', kind: 'official_policy', title: '架空の在宅方針', summary: '架空の概要', version_no: 1,
      effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00Z',
      source_label: '架空規程 p.1', audience_roles: ['manager'], target_job_titles: [], target_grades: [],
      survey_name: null, survey_period_from: null, survey_period_until: null, survey_questions: null,
      target_population: null, population_count: null, response_count: null, usage_scope: null,
    };
    const save = (itemId: string | null, expected: number | null, content: string, reviewed: boolean) => asService(() => db.query<{ item_id: string; content_version: number }>(
      `SELECT * FROM public.save_company_knowledge_draft_with_chunks($1::uuid,$2::uuid,$3::uuid,$4::integer,$5::jsonb,$6::jsonb,$7::boolean)`,
      [ADMIN, COMPANY_A, itemId, expected, JSON.stringify(item), JSON.stringify([{ heading: '在宅勤務', content, sourceRef: 'p.1' }]), reviewed],
    ));
    const created = await save(null, null, '在宅勤務の架空条件です。', false);
    const itemId = created.rows[0].item_id;
    expect(created.rows[0].content_version).toBe(1);
    const unreviewedSearch = await asService(() => db.query(
      `SELECT * FROM public.search_company_knowledge_chunks($1,'manager',NULL,NULL,false,ARRAY['在宅'],10)`, [COMPANY_A],
    ));
    expect(unreviewedSearch.rows).toHaveLength(0);
    await expect(asService(() => db.query(`SELECT public.approve_company_knowledge_item($1,$2,$3,1)`, [ADMIN, COMPANY_A, itemId]))).rejects.toMatchObject({ code: 'PT409' });

    await save(itemId, 1, '在宅勤務は週2日までです。', true);
    const staleApproval = asService(() => db.query(`SELECT public.approve_company_knowledge_item($1,$2,$3,1)`, [ADMIN, COMPANY_A, itemId]));
    await expect(staleApproval).rejects.toMatchObject({ code: 'PT409' });

    const beforeFailure = await asService(() => db.query<{ content_version: number }>(`SELECT content_version FROM public.company_knowledge_items WHERE id=$1`, [itemId]));
    const badUpdate = asService(() => db.query(
      `SELECT * FROM public.save_company_knowledge_draft_with_chunks($1::uuid,$2::uuid,$3::uuid,2,$4::jsonb,$5::jsonb,true)`,
      [ADMIN, COMPANY_A, itemId, JSON.stringify(item), JSON.stringify([{ heading: 'bad', content: '', sourceRef: 'p.1' }])],
    ));
    await expect(badUpdate).rejects.toMatchObject({ code: '23514' });
    const afterFailure = await asService(() => db.query<{ content_version: number }>(`SELECT content_version FROM public.company_knowledge_items WHERE id=$1`, [itemId]));
    const persistedChunks = await asService(() => db.query<{ content: string }>(`SELECT content FROM public.company_knowledge_item_chunks WHERE item_id=$1`, [itemId]));
    expect(beforeFailure.rows[0].content_version).toBe(afterFailure.rows[0].content_version);
    expect(persistedChunks.rows[0].content).toBe('在宅勤務は週2日までです。');
    const goodApproval = await asService(() => db.query<{ approve_company_knowledge_item: number }>(`SELECT public.approve_company_knowledge_item($1,$2,$3,2)`, [ADMIN, COMPANY_A, itemId]));
    expect(goodApproval.rows[0].approve_company_knowledge_item).toBe(2);

    const memberCannotSearch = await asService(() => db.query<{ content: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'member',NULL,NULL,false,ARRAY['在宅'],10)`, [COMPANY_A]));
    const otherCompanyCannotSearch = await asService(() => db.query<{ content: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'manager',NULL,NULL,false,ARRAY['在宅'],10)`, [COMPANY_B]));
    const allowedManager = await asService(() => db.query<{ content: string }>(`SELECT * FROM public.search_company_knowledge_chunks($1,'manager',NULL,NULL,false,ARRAY['在宅'],10)`, [COMPANY_A]));
    expect(memberCannotSearch.rows).toHaveLength(0);
    expect(otherCompanyCannotSearch.rows).toHaveLength(0);
    expect(allowedManager.rows[0].content).toBe('在宅勤務は週2日までです。');

    await expect(asService(() => db.query(`UPDATE public.company_knowledge_items SET summary='上書き' WHERE id=$1`, [itemId]))).rejects.toMatchObject({ code: 'PT409' });
  });

  async function savePrivateCase(situation: string) {
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', false); SELECT set_config('request.jwt.claim.sub', '', false);`);
    try {
      const result = await db.query<{ org_alignment_save_private_draft: string }>(`
        SELECT public.org_alignment_save_private_draft(
          '${OWNER}', '${COMPANY_A}', NULL,
          jsonb_build_object('situationText', '${situation}', 'myRecognitionText', '判断基準の差を感じる', 'idealText', '手順を共有する', 'expectationText', '事前確認', 'counterpartyType', '部門', 'aiResult', '{"title":"架空の分析","participantRecognitionHypothesis":"違う優先基準の可能性"}'::jsonb),
          '{"facts":"架空報告","criteria":"品質と速度","evidence":"","agreement":"確認手順"}'::jsonb
        )`);
      return result.rows[0].org_alignment_save_private_draft;
    } finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
  }

  it('allows the owner to read history and save edited alignment drafts through the existing service-role RPC', async () => {
    const caseId = await savePrivateCase('架空の問題意識');
    const ownerVisible = await asAuthenticated(OWNER, () => db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}'`));
    expect(ownerVisible.rows).toHaveLength(1);
    const directUpdate = await asAuthenticated(OWNER, () => db.query(`UPDATE public.org_alignment_cases SET situation_text = 'direct update' WHERE id = '${caseId}' RETURNING id`));
    expect(directUpdate.rows).toHaveLength(0);

    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', false);`);
    try {
      const updated = await db.query(`SELECT public.org_alignment_save_private_draft(
        '${OWNER}', '${COMPANY_A}', '${caseId}',
        jsonb_build_object('situationText','編集済み架空ケース','myRecognitionText','認識','idealText','理想','expectationText','期待','counterpartyType','部門','aiResult','{}'::jsonb),
        '{"facts":"編集済みの事実欄","criteria":"判断基準","evidence":"根拠","agreement":"更新済みすり合わせ文"}'::jsonb
      )`);
      expect(updated.rows).toHaveLength(1);
    } finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
    const saved = await db.query<{ situation_text: string; draft: { agreement: string } }>(
      `SELECT situation_text, private_alignment_draft AS draft FROM public.org_alignment_cases WHERE id = '${caseId}'`);
    expect(saved.rows[0]).toMatchObject({ situation_text: '架空の問題意識', draft: { agreement: '更新済みすり合わせ文' } });
  });

  it('blocks other employees, administrators, and other-company members from private case read or modification', async () => {
    const caseId = await savePrivateCase('会社境界の架空ケース');
    for (const actor of [OTHER, ADMIN]) {
      const result = await asAuthenticated(actor, () => db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}'`));
      expect(result.rows).toHaveLength(0);
      const update = await asAuthenticated(actor, () => db.query(`UPDATE public.org_alignment_cases SET situation_text = 'unauthorized' WHERE id = '${caseId}' RETURNING id`));
      expect(update.rows).toHaveLength(0);
      const deleteAttempt = await asAuthenticated(actor, () => db.query<{ deleted: number }>(`SELECT public.delete_org_alignment_case('${caseId}') AS deleted`));
      expect(deleteAttempt.rows[0].deleted).toBe(0);
    }
    const crossCompany = await asAuthenticated(OTHER, () => db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}' AND company_id = '${COMPANY_B}'`));
    expect(crossCompany.rows).toHaveLength(0);
    const unchanged = await db.query<{ situation_text: string }>(`SELECT situation_text FROM public.org_alignment_cases WHERE id = '${caseId}'`);
    expect(unchanged.rows[0].situation_text).toBe('会社境界の架空ケース');
  });

  it('allows the owner to promote a private case into the explicitly requested administrator consultation flow', async () => {
    const caseId = await savePrivateCase('管理者相談移行用の架空ケース');
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', false);`);
    try {
      const result = await db.query<{ request: { caseId: string } }>(`SELECT public.org_alignment_create_request(
        '${OWNER}', '${COMPANY_A}',
        jsonb_build_object('savedCaseId','${caseId}','situationText','管理者相談移行用の架空ケース','aiResult','{}'::jsonb),
        'named','確認した内容です','fixture-key-1','架空社員','関係部門'
      ) AS request`);
      expect(result.rows[0].request.caseId).toBe(caseId);
    } finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
    const promoted = await db.query<{ status: string; visibility_mode: string }>(`SELECT status, visibility_mode FROM public.org_alignment_cases WHERE id = '${caseId}'`);
    expect(promoted.rows[0]).toEqual({ status: 'alignment_requested', visibility_mode: 'named' });
    const adminVisible = await asAuthenticated(ADMIN, () => db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}'`));
    expect(adminVisible.rows).toHaveLength(0);
  });

  it('keeps the private draft unreadable by administrators after an explicit consultation', async () => {
    const caseId = await savePrivateCase('相談後の開示確認用の架空ケース');
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', false);`);
    try {
      await db.query(`SELECT public.org_alignment_create_request(
        '${OWNER}', '${COMPANY_A}',
        jsonb_build_object('savedCaseId','${caseId}','situationText','相談後の開示確認用の架空ケース','aiResult','{}'::jsonb),
        'named','相談後も私的な下書きは開示されないことの確認','fixture-key-disclosure','架空社員','関係部門'
      )`);
    } finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }

    const ownerDraft = await asAuthenticated(OWNER, () => db.query<{ draft: { agreement: string } }>(
      `SELECT private_alignment_draft AS draft FROM public.org_alignment_cases WHERE id = '${caseId}'`));
    expect(ownerDraft.rows[0].draft).toMatchObject({ agreement: '確認手順' });

    const adminRead = await asAuthenticated(ADMIN, () => db.query(
      `SELECT id, private_alignment_draft FROM public.org_alignment_cases WHERE id = '${caseId}'`));
    expect(adminRead.rows).toHaveLength(0);
    const adminReturning = await asAuthenticated(ADMIN, () => db.query(
      `UPDATE public.org_alignment_cases SET updated_at = now() WHERE id = '${caseId}' RETURNING private_alignment_draft`));
    expect(adminReturning.rows).toHaveLength(0);
  });

  it('allows owner deletion through the existing protected delete RPC', async () => {
    const caseId = await savePrivateCase('削除用の架空ケース');
    const removed = await asAuthenticated(OWNER, () => db.query<{ deleted: number }>(`SELECT public.delete_org_alignment_case('${caseId}') AS deleted`));
    expect(removed.rows[0].deleted).toBe(1);
    const remaining = await db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}'`);
    expect(remaining.rows).toHaveLength(0);
  });

  it('searches only eligible, company-scoped approved chunks before returning bounded candidates', async () => {
    await db.exec(`SET ROLE service_role;`);
    let itemId = '';
    try {
      const created = await db.query<{ id: string }>(`INSERT INTO public.company_knowledge_items
        (company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, audience_roles, approval_status, created_by, approved_at)
        VALUES ('${COMPANY_A}', 'phase4-policy', 'internal_regulation', '架空の在宅勤務規程', '在宅勤務の適用条件。', 1, '2026-01-01', now() + interval '1 year', '架空資料 p.2', ARRAY['member'], 'approved', '${ADMIN}', now()) RETURNING id`);
      itemId = created.rows[0].id;
      await db.query(`INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed)
        VALUES ('${COMPANY_A}','${itemId}',0,'在宅勤務の頻度','在宅勤務は週2日まで利用できます。','p.2',true)`);
      await db.query(`INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed)
          VALUES ('${COMPANY_B}','${itemId}',1,'他社情報','別会社の秘密の架空情報。','p.3',true)`);
    } finally { await db.exec('RESET ROLE;'); }

    await expect(Promise.resolve().then(() => db.exec(`SET ROLE authenticated; SELECT * FROM public.company_knowledge_item_chunks`))).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE; SET ROLE service_role;');
    try {
      const result = await db.query<{ content: string; source_ref: string; kind: string }>(`SELECT content, source_ref, kind
        FROM public.search_company_knowledge_chunks('${COMPANY_A}', 'member', NULL, NULL, false, ARRAY['在宅','宅勤','週2'], 100)`);
      expect(result.rows).toContainEqual({ content: '在宅勤務は週2日まで利用できます。', source_ref: 'p.2', kind: 'internal_regulation' });
      expect(JSON.stringify(result.rows)).not.toContain('他社の秘密');
    } finally { await db.exec('RESET ROLE;'); }
  });

  it('benchmarks the indexed company keyword path with 100 fictional documents and 1,000 chunks', async () => {
    await db.exec('SET ROLE service_role;');
    try {
      await db.exec(`INSERT INTO public.company_knowledge_items
        (company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, audience_roles, approval_status, created_by, approved_at)
        SELECT '${COMPANY_A}', 'bench-' || i, 'official_policy',
          CASE i WHEN 3 THEN '在宅勤務方針' WHEN 17 THEN '人事評価基準' WHEN 60 THEN '社員アンケート集計' WHEN 72 THEN '有休規則' ELSE '架空業務資料' END,
          '架空の承認済み要約。', 1, '2026-01-01', now() + interval '1 year', '架空資料', ARRAY['member'], 'approved', '${ADMIN}', now()
        FROM generate_series(1, 100) AS i;
        INSERT INTO public.company_knowledge_item_chunks(company_id,item_id,chunk_no,heading,content,source_ref,reviewed)
        SELECT '${COMPANY_A}', item.id, chunk_no,
          CASE WHEN item.topic_key = 'bench-3' AND chunk_no = 6 THEN '在宅勤務の頻度'
            WHEN item.topic_key = 'bench-17' AND chunk_no = 2 THEN '評価基準'
            WHEN item.topic_key = 'bench-60' AND chunk_no = 5 THEN '社員アンケート'
            WHEN item.topic_key = 'bench-72' AND chunk_no = 7 THEN '有休手続き'
            ELSE '一般業務区分 ' || chunk_no END,
          CASE WHEN item.topic_key = 'bench-3' AND chunk_no = 6 THEN '在宅勤務は週2日まで利用できます。'
            WHEN item.topic_key = 'bench-17' AND chunk_no = 2 THEN '評価基準では新規事業への挑戦を評価します。'
            WHEN item.topic_key = 'bench-60' AND chunk_no = 5 THEN '社員アンケートで部門間連携が改善課題となりました。'
            WHEN item.topic_key = 'bench-72' AND chunk_no = 7 THEN '有休の申請手続きは就業規則に従います。'
            ELSE '架空会社の一般業務計画と実行事項を記録しています。' END,
          '架空資料', true
        FROM public.company_knowledge_items item CROSS JOIN generate_series(0, 9) AS chunk_no
        WHERE item.company_id = '${COMPANY_A}' AND item.topic_key LIKE 'bench-%';`);
    } finally { await db.exec('RESET ROLE;'); }

    const cases = [
      { tokens: ['在宅', '宅勤', '週2'], expected: '在宅勤務は週2日まで利用できます。' },
      { tokens: ['評価', '基準', '新規', '事業'], expected: '評価基準では新規事業への挑戦を評価します。' },
      { tokens: ['社員', 'アンケ', '部門', '連携'], expected: '社員アンケートで部門間連携が改善課題となりました。' },
      { tokens: ['有休', '申請', '規則'], expected: '有休の申請手続きは就業規則に従います。' },
    ];
    const start = performance.now();
    const results: Array<{ content: string; match_score: number }[]> = [];
    await db.exec('SET ROLE service_role;');
    try {
      for (const testCase of cases) {
        const result = await db.query<{ content: string; match_score: number }>(`SELECT content, match_score FROM public.search_company_knowledge_chunks(
          '${COMPANY_A}', 'member', NULL, NULL, false, ARRAY[${testCase.tokens.map((token) => `'${token}'`).join(',')}], 100)`);
        results.push(result.rows);
      }
    } finally { await db.exec('RESET ROLE;'); }
    const elapsedMs = performance.now() - start;
    expect(results.every((result, index) => [...result].sort((a, b) => b.match_score - a.match_score)[0]?.content === cases[index].expected)).toBe(true);
    expect(elapsedMs).toBeLessThan(5000);
  });
});
