/** @jest-environment node */
import { execFileSync } from 'node:child_process';

it('提案SQLの議事録はRLSを有効にし、一般ロールから直接読めない', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { PGlite } from '@electric-sql/pglite';
  const db = new PGlite();
  try {
    await db.exec(\`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE TABLE public.companies (id uuid PRIMARY KEY);
      CREATE TABLE public.strategy_data (id uuid PRIMARY KEY);
    \`);
    await db.exec(readFileSync('docs/stage5/project_meetings_schema_proposal.sql', 'utf8'));
    const result = await db.query(\`SELECT
      has_table_privilege('anon','stage5_project_meetings','SELECT') AS anon_read,
      has_table_privilege('authenticated','stage5_project_meetings','SELECT') AS auth_read,
      has_table_privilege('service_role','stage5_project_meetings','INSERT') AS service_write,
      has_table_privilege('service_role','stage5_project_meetings','DELETE') AS service_delete,
      relrowsecurity AS rls
      FROM pg_class WHERE oid = 'public.stage5_project_meetings'::regclass\`);
    console.log(JSON.stringify(result.rows[0]));
  } finally {
    await db.close();
  }
`], { encoding: 'utf-8', timeout: 15_000 });
  expect(JSON.parse(output)).toEqual({ anon_read: false, auth_read: false, service_write: true, service_delete: false, rls: true });
}, 20_000);
