/** @jest-environment node */
import { execFileSync } from 'node:child_process';

it('STAGE5議事録の表は隔離DBで適用・切り戻し・再適用でき、一般ロールから直接読めない', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { PGlite } from '@electric-sql/pglite';
    const migration = readFileSync('supabase/migrations/20261214120000_stage5_project_meetings.sql', 'utf8');
    const rollback = readFileSync('supabase/manual/20261214_stage5_project_meetings_rollback.sql', 'utf8');
    const db = new PGlite();
    const tryExec = async (sql) => { try { await db.exec(sql); return true; } catch { return false; } };
    const insert = (n, status, notes, minutes = "'{}'::jsonb", participants = "'A'") =>
      "INSERT INTO public.stage5_project_meetings (id, company_id, strategy_id, department_id, project_id, meeting_date, participants, minutes, status, notes) VALUES ('00000000-0000-0000-0000-00000000aa" + n + "', '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000005a1', 'd1', 'p1', '2026-12-14', " + participants + ", " + minutes + ", '" + status + "', '" + notes + "')";
    try {
      await db.exec(\`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users (id uuid PRIMARY KEY);
        CREATE TABLE public.companies (id uuid PRIMARY KEY);
        CREATE TABLE public.strategy_data (id uuid PRIMARY KEY);
        INSERT INTO public.companies VALUES ('00000000-0000-0000-0000-00000000c001');
        INSERT INTO public.strategy_data VALUES ('00000000-0000-0000-0000-0000000005a1');
      \`);
      const applied = await tryExec(migration);
      const privileges = (await db.query(\`SELECT
        has_table_privilege('anon','public.stage5_project_meetings','SELECT') AS anon_select,
        has_table_privilege('authenticated','public.stage5_project_meetings','SELECT') AS auth_select,
        has_table_privilege('service_role','public.stage5_project_meetings','SELECT') AS service_select,
        has_table_privilege('service_role','public.stage5_project_meetings','DELETE') AS service_delete,
        (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.stage5_project_meetings'::regclass) AS rls\`)).rows[0];
      const draftOk = await tryExec(insert('01', 'draft', 'メモ'));
      const publishedWithNotesRejected = !(await tryExec(insert('02', 'published', 'メモ')));
      const publishedWithoutNotesOk = await tryExec(insert('03', 'published', ''));
      const nonObjectMinutesRejected = !(await tryExec(insert('04', 'draft', '', "'[]'::jsonb")));
      const rollbackWithRowsRejected = !(await tryExec(rollback));
      await tryExec('ROLLBACK');
      await db.exec("DELETE FROM public.stage5_project_meetings");
      const rollbackEmptyOk = await tryExec(rollback);
      const reapplied = await tryExec(migration);
      console.log(JSON.stringify({ applied, ...privileges, draftOk, publishedWithNotesRejected, publishedWithoutNotesOk, nonObjectMinutesRejected, rollbackWithRowsRejected, rollbackEmptyOk, reapplied }));
    } finally {
      await db.close();
    }
  `], { encoding: 'utf-8', timeout: 30_000 });
  expect(JSON.parse(output)).toEqual({
    applied: true,
    anon_select: false,
    auth_select: false,
    service_select: true,
    service_delete: false,
    rls: true,
    draftOk: true,
    publishedWithNotesRejected: true,
    publishedWithoutNotesOk: true,
    nonObjectMinutesRejected: true,
    rollbackWithRowsRejected: true,
    rollbackEmptyOk: true,
    reapplied: true,
  });
}, 60_000);
