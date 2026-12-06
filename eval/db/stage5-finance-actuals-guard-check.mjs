import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const directory = new URL('../../supabase/', import.meta.url);
const schema = await fs.readFile(new URL('schema_remote_20260708.sql', directory), 'utf8');
const policy = (name) => schema.match(new RegExp(`CREATE POLICY "${name}" ON "public"."strategy_data"[^;]+;`))[0];
const migration = await fs.readFile(new URL('pending/20261206_stage5_finance_actuals_guard.sql', directory), 'utf8');
const rollback = await fs.readFile(new URL('pending/20261206_stage5_finance_actuals_guard_rollback.sql', directory), 'utf8');
const before = [{ name: '第1部門', projects: [{ id: 'p1', title: '案件A' }] }];
const after = [{ name: '第1部門', projects: [{ id: 'p1', title: '案件A', financeActuals: [
  { itemKey: 'EFFECT:REVENUE_UP', ym: '2027-01', amountYen: 25_000_000 },
], financeActualHistory: [] }] }];
const financeJson = JSON.stringify(after);

async function asUser(userId, run) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec('begin');
  try {
    await db.exec('set local role authenticated;');
    const result = await run();
    await db.exec('commit');
    return result;
  } catch (error) {
    await db.exec('rollback');
    throw error;
  } finally {
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

const asMember = (run) => asUser('00000000-0000-4000-8000-0000000000d3', run);
async function asServiceRole(run) {
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
  await db.exec('begin');
  try {
    await db.exec('set local role service_role;');
    const result = await run();
    await db.exec('commit');
    return result;
  } catch (error) {
    await db.exec('rollback');
    throw error;
  } finally {
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

async function assertManagerCanDelete(role, userId) {
  const roleDb = new PGlite();
  try {
    await roleDb.exec(`
      create role authenticated nologin;
      create schema auth;
      create function auth.uid() returns uuid language sql volatile as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create table company_members (company_id text, user_id uuid, role text);
      create table strategy_data (id text primary key, company_id text, departments jsonb);
      grant usage on schema auth to authenticated;
      grant select on company_members to authenticated;
      grant select, insert, update on strategy_data to authenticated;
      alter table strategy_data enable row level security;
      ${policy('strategy_select')}
      ${policy('strategy_update')}
      insert into company_members values ('company-a', '${userId}', '${role}');
      insert into strategy_data values ('a', 'company-a', '${financeJson.replaceAll("'", "''")}');
    `);
    await roleDb.exec(migration);
    await roleDb.exec(`begin; set local role authenticated; set local request.jwt.claim.sub to '${userId}';`);
    const result = await roleDb.query("update strategy_data set departments = '[]'::jsonb where id = 'a' returning id");
    assert.equal(result.rows.length, 1, `${role} may delete the project containing finance actuals`);
    await roleDb.exec('commit');
  } finally {
    await roleDb.close();
  }
}

try {
  await db.exec(`
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql volatile as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table company_members (company_id text, user_id uuid, role text);
    create table strategy_data (id text primary key, company_id text, departments jsonb);
    grant usage on schema auth to authenticated;
    grant select on company_members to authenticated;
    grant select, insert, update on strategy_data to authenticated, service_role;
    alter table strategy_data enable row level security;
    ${policy('strategy_select')}
    ${policy('strategy_update')}
    insert into company_members values
      ('company-a','00000000-0000-4000-8000-0000000000d3','member'),
      ('company-a','00000000-0000-4000-8000-0000000000d4','manager'),
      ('company-a','00000000-0000-4000-8000-0000000000d5','admin');
  `);
  await db.query("insert into strategy_data values ('a','company-a',$1::jsonb), ('b','company-b',$1::jsonb)", [JSON.stringify(before)]);
  // Before the guard, the existing member RLS policy permits a direct finance edit.
  await asMember(async () => {
    const result = await db.query("update strategy_data set departments = $1::jsonb where id = 'a' returning id", [JSON.stringify(after)]);
    assert.equal(result.rows.length, 1);
  });
  await db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(before)]);
  await db.exec(migration);
  await asMember(async () => {
    assert.deepEqual((await db.query('select id from strategy_data')).rows, [{ id: 'a' }]);
    assert.equal((await db.query("update strategy_data set departments = departments where id = 'a' returning id")).rows.length, 1);
    assert.equal((await db.query("update strategy_data set departments = departments where id = 'b' returning id")).rows.length, 0);
  });
  await assert.rejects(asMember(() => db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(after)])), { code: '42501' });
  await asServiceRole(async () => {
    await db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(after)]);
  });
  await asMember(async () => {
    const result = await db.query("update strategy_data set departments = jsonb_set(departments, '{0,projects,0,title}', '\"更新した名称\"') where id = 'a' returning departments");
    assert.deepEqual(result.rows[0].departments[0].projects[0].financeActuals, after[0].projects[0].financeActuals);
  });
  // Full save and STAGE3/4 edits to unrelated fields remain possible.
  await asMember(async () => {
    const result = await db.query("update strategy_data set departments = jsonb_set(departments, '{0,name}', '\"改称部門\"') where id = 'a' returning departments");
    assert.deepEqual(result.rows[0].departments[0].projects[0].financeActuals, after[0].projects[0].financeActuals);
  });
  // Moving a project to another department keeps finance rows intact.
  const moved = [{ name: '移動先', projects: after[0].projects }];
  await asMember(async () => {
    const result = await db.query("update strategy_data set departments = $1::jsonb where id = 'a' returning departments", [JSON.stringify(moved)]);
    assert.deepEqual(result.rows[0].departments[0].projects[0].financeActuals, after[0].projects[0].financeActuals);
  });
  // A member cannot delete financial actuals indirectly through a project or department delete.
  await assert.rejects(asMember(() => db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify([{ name: '移動先', projects: [] }])])), { code: '42501' });
  await assert.rejects(asMember(() => db.query("update strategy_data set departments = '[]'::jsonb where id = 'a'")), { code: '42501' });
  // Existing management lifecycle operations remain available to manager/admin roles.
  await assertManagerCanDelete('manager', '00000000-0000-4000-8000-0000000000d4');
  await asServiceRole(async () => {
    await db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(after)]);
  });
  await assertManagerCanDelete('admin', '00000000-0000-4000-8000-0000000000d5');
  await asServiceRole(async () => {
    await db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(after)]);
  });
  // Admin/service-role initialization and restore remain able to replace data.
  await db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(after)]);
  await assert.rejects(asMember(() => db.query("update strategy_data set departments = $1::jsonb where id = 'a'", [JSON.stringify(before)])), { code: '42501' });
  await db.exec(rollback);
  const unguarded = JSON.parse(financeJson);
  unguarded[0].projects[0].financeActuals[0].amountYen = 1;
  await asMember(async () => {
    const result = await db.query("update strategy_data set departments = $1::jsonb where id = 'a' returning departments", [JSON.stringify(unguarded)]);
    assert.equal(result.rows[0].departments[0].projects[0].financeActuals[0].amountYen, 1);
  });
  console.log('PASS: tenant separation, finance entry guard, full save, member delete denial, manager/admin delete, department transfer, service-role restore, API writes, rollback');
} finally {
  await db.close();
}
