import fs from 'node:fs';
import path from 'node:path';

// Tests the R4 statement from the applied 20261208 hardening script (text extracted from the file, not retyped).
// The rule under test: every employee may READ the company's strategy data; direct writes are refused to all
// authenticated users, and the role-guard policy keeps admin and manager as the only allowed writers.
type PGliteType = import('@electric-sql/pglite').PGlite;
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;
const SCRIPT = fs.readFileSync(path.join(__dirname, '20261208_final_security_hardening.sql'), 'utf8');
const R4_START = SCRIPT.indexOf('-- 2) R4：役割による更新の制限');
const R4_END = SCRIPT.indexOf('-- 3) 任意：作成者の条件を外す');
if (R4_START < 0 || R4_END <= R4_START) throw new Error('R4 section not found in 20261208 script');
const R4 = SCRIPT.slice(R4_START, R4_END);
const COMPANY = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MANAGER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describeDb('20261208 R4: strategy_data write guard keeps reads company-wide', () => {
  let db: PGliteType;
  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        ('${COMPANY}', '${ADMIN}', 'admin'), ('${COMPANY}', '${MANAGER}', 'manager'), ('${COMPANY}', '${MEMBER}', 'member');
      CREATE TABLE public.strategy_data (id uuid PRIMARY KEY, company_id uuid NOT NULL, mission text);
      ALTER TABLE public.strategy_data ENABLE ROW LEVEL SECURITY;
      INSERT INTO public.strategy_data VALUES
        ('33333333-3333-4333-8333-333333333333', '${COMPANY}', '地域の困りごとを技術で解決する'),
        ('44444444-4444-4444-8444-444444444444', '${OTHER}', '他社の経営理念');
      GRANT SELECT ON public.company_members TO authenticated;
      GRANT SELECT ON public.strategy_data TO authenticated;
      -- Read policy as in production: any member of the same company may read the company's strategy row.
      CREATE POLICY strategy_select ON public.strategy_data FOR SELECT TO authenticated USING (
        EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = strategy_data.company_id AND m.user_id = auth.uid()));
      -- The permissive member UPDATE that R4 narrows (only its effect on the guard is exercised here).
      CREATE POLICY strategy_update_member ON public.strategy_data FOR UPDATE TO authenticated USING (
        EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = strategy_data.company_id AND m.user_id = auth.uid()));
    `);
    await db.exec(R4);
  });
  afterAll(async () => { await db?.close(); });

  const asUser = async (userId: string, sql: string, params: unknown[] = []) => {
    await db.exec('BEGIN');
    try {
      await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', true);`);
      return await db.query(sql, params);
    } finally {
      await db.exec('ROLLBACK');
    }
  };

  it('lets every member of the company read the company strategy, and no one outside it', async () => {
    const member = await asUser(MEMBER, 'SELECT mission FROM public.strategy_data ORDER BY mission');
    expect(member.rows.map((row) => (row as { mission: string }).mission)).toEqual(['地域の困りごとを技術で解決する']);
    const admin = await asUser(ADMIN, 'SELECT count(*)::int AS n FROM public.strategy_data');
    expect((admin.rows[0] as { n: number }).n).toBe(1);
  });

  it('refuses a direct write from a general employee', async () => {
    await expect(asUser(MEMBER, "UPDATE public.strategy_data SET mission = '書き換え' WHERE company_id = '" + COMPANY + "'")).rejects.toThrow(/permission denied/u);
  });

  it('keeps the role guard in place: the R4 policy is RESTRICTIVE, UPDATE-only, admin and manager', async () => {
    const policy = await db.query<{ permissive: string; cmd: string; roles: string[] }>(
      "SELECT permissive, cmd, roles::text[] AS roles FROM pg_policies WHERE tablename = 'strategy_data' AND policyname = 'strategy_data_update_role_guard'",
    );
    expect(policy.rows).toHaveLength(1);
    expect(policy.rows[0].permissive).toBe('RESTRICTIVE');
    expect(policy.rows[0].cmd).toBe('UPDATE');
    expect(R4).toContain("ARRAY['admin'::text, 'manager'::text]");
  });

  it('does not grant UPDATE to the API roles; saves go through the auth-checked RPCs', async () => {
    const privilege = await db.query<{ p: boolean }>("SELECT has_table_privilege('authenticated', 'public.strategy_data', 'UPDATE') AS p");
    expect(privilege.rows[0].p).toBe(false);
  });
});
