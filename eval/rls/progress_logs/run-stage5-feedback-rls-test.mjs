import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const fixture = 'eval/rls/progress_logs/fixtures/base-schema.sql';
const previous = readFileSync('supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql', 'utf8');
const migration = readFileSync('supabase/migrations/20261229000100_stage5_employee_feedback.sql', 'utf8');
const rollback = readFileSync('supabase/manual/20261229_stage5_employee_feedback_rollback.sql', 'utf8');
const check = readFileSync('supabase/manual/20261229_stage5_employee_feedback_check.sql', 'utf8');
const uuid = (suffix) => '00000000-0000-4000-8000-0000000000' + suffix;
const [companyA, companyB, owner, member, other, okrA, okrB, existing, foreign, manager, admin] =
  ['ca', 'cb', 'a1', 'a2', 'b1', 'd1', 'd2', 'e1', 'e2', 'a3', 'a4'].map(uuid);

test('既存ACLから適用・切り戻しでき、同社の本人フィードバックだけ書き換えられる', async () => {
  const db = new PGlite();
  try {
    await db.exec(readFileSync(fixture, 'utf8'));
    await db.exec(`
      CREATE SCHEMA rls_private;
      GRANT USAGE ON SCHEMA rls_private TO authenticated;
      CREATE TABLE strategy_data (id uuid, company_id uuid, departments jsonb);
      ALTER TABLE okrs ADD COLUMN owner_user_id uuid;
    `);
    await db.exec(previous.slice(previous.indexOf('CREATE OR REPLACE FUNCTION rls_private.progress_log_scope_allowed'),
      previous.indexOf('GRANT EXECUTE ON FUNCTION rls_private.progress_log_scope_allowed') +
      'GRANT EXECUTE ON FUNCTION rls_private.progress_log_scope_allowed(uuid,uuid,uuid) TO authenticated;'.length));
    await db.exec(previous.slice(previous.indexOf('CREATE OR REPLACE FUNCTION public.phase1_progress_logs_identity_guard'),
      previous.indexOf('DO $service_acl_check$')));
    await db.exec(`
      INSERT INTO auth.users VALUES ('${owner}'), ('${member}'), ('${other}'), ('${manager}'), ('${admin}');
      INSERT INTO companies(id) VALUES ('${companyA}'), ('${companyB}');
      INSERT INTO company_members(company_id, user_id, role)
        VALUES ('${companyA}', '${owner}', 'member'), ('${companyA}', '${member}', 'member'),
          ('${companyB}', '${other}', 'member'), ('${companyA}', '${manager}', 'manager'), ('${companyA}', '${admin}', 'admin');
      INSERT INTO okrs(id, company_id, owner_user_id) VALUES ('${okrA}', '${companyA}', '${owner}'), ('${okrB}', '${companyB}', '${other}');
      INSERT INTO progress_logs(id, user_id, company_id, okr_id, content)
        VALUES ('${existing}', '${owner}', '${companyA}', '${okrA}', '[FB]同僚の投稿'),
          ('${foreign}', '${other}', '${companyB}', '${okrB}', '[FB]他社の投稿');
    `);
    const actAs = (user) => db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', false)`);
    const insert = (author = member, company = companyA, okr = okrA, content = '__META__:{}\n[FB]\n本人の投稿', score = null) =>
      db.query('INSERT INTO progress_logs(user_id, company_id, okr_id, content, score) VALUES ($1,$2,$3,$4,$5) RETURNING id', [author, company, okr, content, score]);

    await actAs(member);
    await assert.rejects(insert(), { code: '42501' });
    await db.exec('RESET ROLE');
    await db.exec(check);
    await db.exec(migration);
    await db.exec(check);
    await actAs(member);
    const { rows: [{ id }] } = await insert();
    assert.deepEqual((await db.query('SELECT id FROM progress_logs ORDER BY id')).rows.map((row) => row.id).sort(), [id, existing].sort());
    assert.deepEqual((await db.query("UPDATE progress_logs SET content = '[FB]編集' WHERE id = $1 RETURNING id", [id])).rows, [{ id }]);
    await assert.rejects(db.query("UPDATE progress_logs SET content = '進捗' WHERE id = $1", [id]), { code: '42501' });
    await assert.rejects(db.query('UPDATE progress_logs SET company_id = $1 WHERE id = $2', [companyB, id]), { code: '42501' });
    await assert.rejects(db.query('UPDATE progress_logs SET score = 5 WHERE id = $1', [id]), { code: '42501' });
    assert.deepEqual((await db.query("UPDATE progress_logs SET content = '[FB]変更' WHERE id IN ($1,$2) RETURNING id", [existing, foreign])).rows, []);
    assert.deepEqual((await db.query('DELETE FROM progress_logs WHERE id IN ($1,$2) RETURNING id', [existing, foreign])).rows, []);
    await assert.rejects(insert(owner), { code: '42501' });
    await assert.rejects(insert(member, companyB, okrB), { code: '42501' });
    await assert.rejects(insert(member, companyA, okrB), { code: '42501' });
    await assert.rejects(insert(member, companyA, okrA, '[FB]評点を送信', 5), { code: '42501' });
    await assert.rejects(insert(member, companyA, okrA, '担当外の通常進捗'), { code: '42501' });
    assert.deepEqual((await db.query('DELETE FROM progress_logs WHERE id = $1 RETURNING id', [id])).rows, [{ id }]);

    for (const actor of [manager, admin]) {
      await actAs(actor);
      assert.equal((await insert(actor)).rows.length, 1);
      assert.deepEqual((await db.query('DELETE FROM progress_logs WHERE id = $1 RETURNING id', [existing])).rows, []);
    }
    await actAs(owner);
    assert.equal((await insert(owner, companyA, okrA, '本人の通常進捗')).rows.length, 1);
    await actAs(member);
    const saved = (await insert()).rows[0].id;
    await db.exec('RESET ROLE');
    await db.exec(rollback);
    await actAs(member);
    await assert.rejects(insert(), { code: '42501' });
    assert.deepEqual((await db.query('SELECT id FROM progress_logs WHERE id = $1', [saved])).rows, [{ id: saved }]);
    await db.exec('RESET ROLE');
    await db.exec(migration);
    await actAs(member);
    assert.equal((await insert()).rows.length, 1);
  } finally {
    await db.close();
  }
});
