import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261218000100_company_knowledge.sql'), 'utf8');
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MANAGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describeDb('company knowledge migration', () => {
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
      INSERT INTO auth.users VALUES ('${ADMIN}'), ('${MANAGER}'), ('${MEMBER}');
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      INSERT INTO public.companies VALUES ('${COMPANY_A}'), ('${COMPANY_B}');
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        ('${COMPANY_A}', '${ADMIN}', 'admin'), ('${COMPANY_A}', '${MANAGER}', 'manager'),
        ('${COMPANY_A}', '${MEMBER}', 'member');
      GRANT SELECT ON public.company_members TO authenticated;
      CREATE TABLE public.user_company_profiles (
        company_id uuid, user_id uuid, job_title text, updated_at timestamptz DEFAULT now(),
        PRIMARY KEY(company_id, user_id)
      );
      INSERT INTO public.user_company_profiles(company_id, user_id, job_title)
        VALUES ('${COMPANY_A}', '${MANAGER}', '営業部長'), ('${COMPANY_A}', '${MEMBER}', '開発者');
      GRANT SELECT, UPDATE ON public.user_company_profiles TO authenticated, service_role;
    `);
    await db.exec(MIGRATION);
    await db.exec('GRANT SELECT, UPDATE ON public.user_company_profiles TO authenticated; GRANT SELECT ON public.company_members TO authenticated');
    await db.exec(`SET ROLE service_role; UPDATE public.user_company_profiles
      SET knowledge_target_verified_at = now(), knowledge_target_verified_by = '${ADMIN}'
      WHERE company_id = '${COMPANY_A}' AND user_id = '${MANAGER}'; RESET ROLE`);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  it('stores only aggregate fields and applies company, role, target, approval and expiry RLS', async () => {
    const columns = await db.query<{ column_name: string }>(`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'company_knowledge_items'
    `);
    const names = columns.rows.map(({ column_name }) => column_name);
    expect(names).not.toEqual(expect.arrayContaining(['raw_responses', 'respondent_names', 'salary', 'individual_rating']));
    const profilePrivileges = await db.query<{ can_update: boolean }>(`SELECT has_table_privilege('authenticated', 'public.user_company_profiles', 'UPDATE') AS can_update`);
    expect(profilePrivileges.rows[0].can_update).toBe(true);
    await db.exec(`
      SET ROLE service_role;
      INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no,
        effective_from, expires_at, source_label, audience_roles, target_job_titles, approval_status, created_by, approved_at)
      VALUES
        ('${COMPANY_A}', 'sales', 'evaluation_criteria', '営業基準', '顧客課題把握', 1, current_date - 1, now() + interval '1 year', '架空規程', ARRAY['manager'], ARRAY['営業部長'], 'approved', '${ADMIN}', now()),
        ('${COMPANY_A}', 'draft', 'official_policy', '下書き', '未承認', 1, current_date - 1, now() + interval '1 year', '架空規程', ARRAY['manager'], '{}', 'draft', '${ADMIN}', null),
        ('${COMPANY_A}', 'expired', 'official_policy', '期限切れ', '古い', 1, current_date - 1, now() - interval '1 day', '架空規程', ARRAY['manager'], '{}', 'approved', '${ADMIN}', now()),
        ('${COMPANY_A}', 'member-policy', 'official_policy', 'メンバー対象外', '限定', 1, current_date - 1, now() + interval '1 year', '架空規程', ARRAY['admin'], '{}', 'approved', '${ADMIN}', now()),
        ('${COMPANY_B}', 'other-company', 'official_policy', '他社', '他社のみ', 1, current_date - 1, now() + interval '1 year', '別規程', ARRAY['manager'], '{}', 'approved', '${ADMIN}', now());
      RESET ROLE;
      SELECT set_config('request.jwt.claim.sub', '${MANAGER}', false);
      SET ROLE authenticated;
    `);
    let managerRows;
    try { managerRows = await db.query<{ topic_key: string }>(`SELECT topic_key FROM public.company_knowledge_items ORDER BY topic_key`); }
    catch (error) { throw new Error(`manager rows query: ${String(error)}`); }
    expect(managerRows.rows).toEqual([{ topic_key: 'sales' }]);
    await db.exec('RESET ROLE');
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${MEMBER}', false); SET ROLE authenticated`);
    let memberRows;
    try { memberRows = await db.query<{ topic_key: string }>(`SELECT topic_key FROM public.company_knowledge_items`); }
    catch (error) { throw new Error(`member rows query: ${String(error)}`); }
    expect(memberRows.rows).toEqual([]);
    await expect(Promise.resolve().then(() => db.exec(`UPDATE public.user_company_profiles SET knowledge_target_verified_at = now(), knowledge_target_verified_by = '${MEMBER}'
      WHERE company_id = '${COMPANY_A}' AND user_id = '${MEMBER}'`))).rejects.toThrow(/knowledge_target_verification_is_admin_only/);
    await expect(Promise.resolve().then(() => db.exec(`INSERT INTO public.company_knowledge_items(company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label, created_by)
      VALUES ('${COMPANY_A}', 'no-write', 'official_policy', 'x', 'x', 1, current_date, now() + interval '1 day', 'x', '${MEMBER}')`))).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
    await expect(Promise.resolve().then(() => db.exec(`SET ROLE service_role; INSERT INTO public.company_knowledge_items(
      company_id, topic_key, kind, title, summary, version_no, effective_from, expires_at, source_label,
      audience_roles, target_job_titles, approval_status, created_by, approved_at)
      VALUES ('${COMPANY_A}', 'sales', 'evaluation_criteria', '営業基準 v2', '重複期間', 2, current_date - 1,
        now() + interval '1 year', '架空規程', ARRAY['manager'], ARRAY['営業部長'], 'approved', '${ADMIN}', now())`)))
      .rejects.toThrow(/approved_version_period_overlap/);
    await db.exec('RESET ROLE');
    await db.exec(`SET ROLE service_role; DELETE FROM public.company_knowledge_items WHERE company_id = '${COMPANY_A}' AND topic_key = 'sales'; RESET ROLE`);
    const deleted = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.company_knowledge_items WHERE company_id = '${COMPANY_A}' AND topic_key = 'sales'`);
    expect(deleted.rows[0].count).toBe(0);
  });
});
