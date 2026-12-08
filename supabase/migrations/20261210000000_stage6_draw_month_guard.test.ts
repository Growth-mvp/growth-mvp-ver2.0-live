import fs from 'node:fs';
import path from 'node:path';

type PGliteType = import('@electric-sql/pglite').PGlite;
const MIGRATION = fs.readFileSync(path.join(__dirname, '20261210000000_stage6_draw_month_guard.sql'), 'utf8');
const PRECHECK = fs.readFileSync(path.join(__dirname, '../manual/20261210_stage6_draw_month_precheck.sql'), 'utf8');
const POSTCHECK = fs.readFileSync(path.join(__dirname, '../manual/20261210_stage6_draw_month_postcheck.sql'), 'utf8');
const BASE_MIGRATION = fs.readFileSync(path.join(__dirname, '20261207000100_business_acl_snapshot_rpc.sql'), 'utf8');
const RPC = BASE_MIGRATION.match(/CREATE OR REPLACE FUNCTION public\.save_strategy_data_snapshot\([\s\S]*?\n\$\$;/)?.[0];
if (!RPC) throw new Error('Could not extract the production save_strategy_data_snapshot definition');

const COMPANY = '10000000-0000-4000-8000-000000000001';
const ADMIN = '10000000-0000-4000-8000-000000000002';
const MANAGER = '10000000-0000-4000-8000-000000000003';
const STRATEGY = '20000000-0000-4000-8000-000000000001';
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

describeDb('STAGE6 drawMonth DB guard', () => {
  let db: PGliteType;

  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon nologin;
      CREATE ROLE authenticated nologin;
      CREATE ROLE service_role nologin bypassrls;
      CREATE SCHEMA auth;
      CREATE SCHEMA rls_private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
      INSERT INTO public.company_members VALUES
        ('${COMPANY}', '${ADMIN}', 'admin'), ('${COMPANY}', '${MANAGER}', 'manager');
      CREATE FUNCTION rls_private.strategy_role(p_company uuid, p_actor uuid)
      RETURNS text LANGUAGE sql STABLE AS $$
        SELECT role FROM public.company_members WHERE company_id = p_company AND user_id = p_actor LIMIT 1
      $$;
      CREATE TABLE public.strategy_data (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, revision integer NOT NULL DEFAULT 1,
        csv_finance_data jsonb, mission text, user_id uuid, updated_by uuid,
        updated_at timestamptz, created_at timestamptz
      );
      CREATE FUNCTION public.test_revision_bump() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.revision := OLD.revision + 1; RETURN NEW; END
      $$;
      CREATE TRIGGER trg_revision_bump BEFORE UPDATE ON public.strategy_data
      FOR EACH ROW EXECUTE FUNCTION public.test_revision_bump();
      INSERT INTO public.strategy_data (id, company_id, revision, csv_finance_data, mission)
      VALUES ('${STRATEGY}', '${COMPANY}', 1, '{"financePlanAssumptions":{"formatVersion":1,"newLoans":[]}}', 'before');
    `);

    await db.exec(RPC);
    await db.exec(`GRANT EXECUTE ON FUNCTION public.save_strategy_data_snapshot(uuid,uuid,integer,jsonb) TO authenticated;`);
    await db.exec(MIGRATION);
  }, 120_000);

  beforeEach(async () => {
    await db.exec(`ALTER TABLE public.strategy_data DISABLE TRIGGER trg_revision_bump;
      UPDATE public.strategy_data SET revision = 1,
        csv_finance_data = '{"financePlanAssumptions":{"formatVersion":1,"newLoans":[]}}'::jsonb,
        mission = 'before' WHERE id = '${STRATEGY}';
      ALTER TABLE public.strategy_data ENABLE TRIGGER trg_revision_bump;`);
  });

  afterAll(async () => { await db.close(); });

  async function asActor<T>(actor: string, role: string, row: Record<string, unknown>) {
    void role;
    const current = await db.query<{ revision: number }>(
      `SELECT revision FROM public.strategy_data WHERE id = $1`, [STRATEGY],
    );
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${actor}', false);`);
    try {
      return await db.query<T>(`SELECT public.save_strategy_data_snapshot($1, $2, $3, $4::jsonb) AS saved`, [
        COMPANY, STRATEGY, current.rows[0].revision, JSON.stringify(row),
      ]);
    } finally {
      await db.exec('RESET ROLE; SELECT set_config(\'request.jwt.claim.sub\', \'\', false);');
    }
  }

  it.each([[ADMIN, 'admin'], [MANAGER, 'manager']])(
    'rejects invalid months through the authenticated %s RPC without changing row data or revision',
    async (actor, role) => {
      const invalidValues = [0, 13, 1.5, '6', true, [], {}];
      for (const value of invalidValues) {
        const before = await db.query<{ revision: number; mission: string; csv_finance_data: unknown }>(
          `SELECT revision, mission, csv_finance_data FROM public.strategy_data WHERE id = $1`, [STRATEGY],
        );
        await expect(asActor(actor as string, role as string, {
          csv_finance_data: { financePlanAssumptions: { formatVersion: 1, newLoans: [{ id: 'n1', drawMonth: value }] } },
        })).rejects.toThrow('stage6_draw_month_invalid');

        const row = await db.query<{ revision: number; mission: string; csv_finance_data: unknown }>(
          `SELECT revision, mission, csv_finance_data FROM public.strategy_data WHERE id = $1`, [STRATEGY],
        );
        expect(row.rows[0]).toEqual(before.rows[0]);
      }
    },
  );

  it.each([[ADMIN, 'admin'], [MANAGER, 'manager']])(
    'allows valid, blank, and omitted drawMonth values through the authenticated %s RPC',
    async (actor, role) => {
      for (const drawMonth of [1, 12, null, undefined]) {
        const loan: Record<string, unknown> = { id: 'n1' };
        if (drawMonth !== undefined) loan.drawMonth = drawMonth;
        const saved = await asActor<{ saved: any }>(actor as string, role as string, {
          csv_finance_data: { financePlanAssumptions: { formatVersion: 1, newLoans: [loan] } },
        });
        expect(saved.rows[0].saved).toMatchObject({ revision: expect.any(Number) });
        await db.exec(`ALTER TABLE public.strategy_data DISABLE TRIGGER trg_revision_bump;
          UPDATE public.strategy_data SET revision = 1,
            csv_finance_data = '{"financePlanAssumptions":{"formatVersion":1,"newLoans":[]}}'::jsonb,
            mission = 'before' WHERE id = '${STRATEGY}';
          ALTER TABLE public.strategy_data ENABLE TRIGGER trg_revision_bump;`);
      }
    },
  );

  it('allows non-financial saves and leaves unchanged legacy invalid months untouched', async () => {
    await db.exec(`ALTER TABLE public.strategy_data DISABLE TRIGGER trg_stage6_new_loan_draw_month_guard;
      UPDATE public.strategy_data SET csv_finance_data =
        '{"financePlanAssumptions":{"formatVersion":1,"newLoans":[{"id":"legacy","drawMonth":13}]}}'::jsonb
        WHERE id = '${STRATEGY}';
      ALTER TABLE public.strategy_data ENABLE TRIGGER trg_stage6_new_loan_draw_month_guard;`);
    const legacyCsv = {
      financeBS: [{ year: 2026, cash: 100 }],
      financePlanAssumptions: { formatVersion: 1, newLoans: [{ id: 'legacy', drawMonth: 13 }] },
    };
    const result = await asActor<{ saved: any }>(ADMIN, 'admin', { csv_finance_data: legacyCsv, mission: 'after' });
    expect(result.rows[0].saved).toMatchObject({ mission: 'after', revision: expect.any(Number) });
    const row = await db.query<{ revision: number; mission: string; csv_finance_data: any }>(
      `SELECT revision, mission, csv_finance_data FROM public.strategy_data WHERE id = $1`, [STRATEGY],
    );
    expect(row.rows[0].mission).toBe('after');
    expect(row.rows[0].csv_finance_data.financeBS).toEqual([{ year: 2026, cash: 100 }]);
    expect(row.rows[0].csv_finance_data.financePlanAssumptions.newLoans[0].drawMonth).toBe(13);
  });

  it('read-only precheck reports existing invalid months without modifying rows', async () => {
    await db.exec(`ALTER TABLE public.strategy_data DISABLE TRIGGER trg_revision_bump;
      ALTER TABLE public.strategy_data DISABLE TRIGGER trg_stage6_new_loan_draw_month_guard;
      UPDATE public.strategy_data SET csv_finance_data =
        '{"financePlanAssumptions":{"formatVersion":1,"newLoans":[{"id":"legacy","drawMonth":13}]}}'::jsonb
        WHERE id = '${STRATEGY}';
      ALTER TABLE public.strategy_data ENABLE TRIGGER trg_stage6_new_loan_draw_month_guard;
      ALTER TABLE public.strategy_data ENABLE TRIGGER trg_revision_bump;`);
    const before = await db.query(`SELECT revision, csv_finance_data FROM public.strategy_data WHERE id = $1`, [STRATEGY]);
    const output = await db.exec(PRECHECK);
    const reported = output.flatMap((result) => result.rows ?? []).find((row: any) => row.strategy_id === STRATEGY);
    expect(reported).toMatchObject({ strategy_id: STRATEGY, loan_index: 1, stored_value: 13, issue: 'outside 1..12' });
    const after = await db.query(`SELECT revision, csv_finance_data FROM public.strategy_data WHERE id = $1`, [STRATEGY]);
    expect(after.rows).toEqual(before.rows);
  });

  it('read-only postcheck reports the installed trigger and private helper permissions', async () => {
    const output = await db.exec(POSTCHECK);
    const rows = output.flatMap((result) => result.rows ?? []);
    expect(rows).toContainEqual(expect.objectContaining({
      tgname: 'trg_stage6_new_loan_draw_month_guard', tgenabled: 'O', trigger_function: 'guard_stage6_new_loan_draw_month',
    }));
    expect(rows).toContainEqual(expect.objectContaining({
      anon_can_call_helper: false, authenticated_can_call_helper: false,
      anon_can_call_trigger_function: false, authenticated_can_call_trigger_function: false,
    }));
  });
});
