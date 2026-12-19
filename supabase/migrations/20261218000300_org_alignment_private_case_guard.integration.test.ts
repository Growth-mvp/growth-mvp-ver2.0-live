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

    for (const migrationName of [
      '20261218000100_company_knowledge.sql',
      '20261218000200_org_alignment_consented_ai_knowledge.sql',
      '20261202000000_org_alignment_anonymous_owner.sql',
      '20261215000100_org_alignment_private_draft_persistence.sql',
      '20261215000200_org_alignment_private_draft_guards.sql',
      '20261218000300_org_alignment_private_case_guard.sql',
      '20261218000400_org_alignment_consented_content_v2.sql',
    ]) {
      await db.exec(fs.readFileSync(path.join(__dirname, migrationName), 'utf8'));
    }
  }, 120_000);
  afterAll(async () => { await db.close(); });

  async function asAuthenticated<T>(userId: string, work: () => Promise<T>): Promise<T> {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false); SELECT set_config('request.jwt.claim.role', 'authenticated', false);`);
    try { return await work(); }
    finally { await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.sub\', \'\', false); SELECT set_config(\'request.jwt.claim.role\', \'\', false);'); }
  }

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
    expect(adminVisible.rows).toHaveLength(1);
  });

  it('allows owner deletion through the existing protected delete RPC', async () => {
    const caseId = await savePrivateCase('削除用の架空ケース');
    const removed = await asAuthenticated(OWNER, () => db.query<{ deleted: number }>(`SELECT public.delete_org_alignment_case('${caseId}') AS deleted`));
    expect(removed.rows[0].deleted).toBe(1);
    const remaining = await db.query(`SELECT id FROM public.org_alignment_cases WHERE id = '${caseId}'`);
    expect(remaining.rows).toHaveLength(0);
  });
});
