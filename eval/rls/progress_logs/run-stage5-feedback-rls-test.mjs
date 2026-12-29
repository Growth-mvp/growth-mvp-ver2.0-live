import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const fixture = 'eval/rls/progress_logs/fixtures/base-schema.sql';
const permissive = readFileSync('supabase/pending/20261114_progress_logs_rls_authorization.sql', 'utf8');
const restrictive = readFileSync('supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql', 'utf8');
const migration = readFileSync('supabase/migrations/20261229000100_stage5_employee_feedback.sql', 'utf8');
const rollback = readFileSync('supabase/manual/20261229_stage5_employee_feedback_rollback.sql', 'utf8');
const check = readFileSync('supabase/manual/20261229_stage5_employee_feedback_check.sql', 'utf8');
const uuid = (suffix) => '00000000-0000-4000-8000-0000000000' + suffix;
const [companyA, companyB, owner, member, other, okrA, okrB, okrA2, existing, foreign, legacy, manager, admin] =
  ['ca', 'cb', 'a1', 'a2', 'b1', 'd1', 'd2', 'd3', 'e1', 'e2', 'e3', 'a3', 'a4'].map(uuid);

test('STAGE5 feedback policy migration with both production policy layers', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(readFileSync(fixture, 'utf8'));
    await db.exec(`
      CREATE TABLE strategy_data (id uuid, company_id uuid, departments jsonb);
      ALTER TABLE okrs ADD COLUMN owner_user_id uuid;
    `);
    // Use the repository definitions corresponding to both layers reported in
    // the production precheck. The old pending script's precheck is for the
    // July ACL, before either of these layers was installed.
    await db.exec(permissive.slice(permissive.indexOf('create schema if not exists rls_private'), permissive.lastIndexOf('commit;')));
    await db.exec(restrictive.slice(restrictive.indexOf('CREATE OR REPLACE FUNCTION rls_private.progress_log_scope_allowed'),
      restrictive.indexOf('-- Member patch validation')));
    await db.exec(restrictive.slice(restrictive.indexOf('CREATE OR REPLACE FUNCTION public.phase1_progress_logs_identity_guard'),
      restrictive.indexOf('DO $service_acl_check$')));
    await db.exec(`
      INSERT INTO auth.users VALUES ('${owner}'), ('${member}'), ('${other}'), ('${manager}'), ('${admin}');
      INSERT INTO companies(id) VALUES ('${companyA}'), ('${companyB}');
      INSERT INTO company_members(company_id, user_id, role)
        VALUES ('${companyA}', '${owner}', 'member'), ('${companyA}', '${member}', 'member'),
          ('${companyB}', '${other}', 'member'), ('${companyA}', '${manager}', 'manager'), ('${companyA}', '${admin}', 'admin');
      INSERT INTO okrs(id, company_id, owner_user_id)
        VALUES ('${okrA}', '${companyA}', '${owner}'), ('${okrB}', '${companyB}', '${other}'), ('${okrA2}', '${companyA}', '${member}');
      INSERT INTO progress_logs(id, user_id, company_id, okr_id, content, score, rating)
        VALUES ('${existing}', '${owner}', '${companyA}', '${okrA}', '[FB]同僚の投稿', NULL, NULL),
          ('${foreign}', '${other}', '${companyB}', '${okrB}', '[FB]他社の投稿', NULL, NULL),
          ('${legacy}', '${admin}', '${companyA}', '${okrA}', '[FB]以前の評点付き記録', 4, 4);
    `);

    const actAs = (user) => db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', false)`);
    const resetRole = () => db.exec('RESET ROLE');
    const insert = ({
      author = member, company = companyA, okr = okrA, content = '__META__:{}\n[FB]\n本人の投稿',
      score = null, rating = null, status = null, progressText = null, helpRequest = null,
    } = {}) => db.query(`
      INSERT INTO progress_logs(user_id, company_id, okr_id, content, score, rating, status, progress_text, help_request)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id
    `, [author, company, okr, content, score, rating, status, progressText, helpRequest]);
    const updateContent = (id, content) =>
      db.query('UPDATE progress_logs SET content = $1 WHERE id = $2 RETURNING id', [content, id]);
    const remove = (id) => db.query('DELETE FROM progress_logs WHERE id = $1 RETURNING id', [id]);
    const getPolicies = async () => (await db.query(`
      SELECT policyname, permissive, cmd, roles, qual, with_check FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'progress_logs' ORDER BY policyname COLLATE "C"
    `)).rows;
    const getTriggers = async () => (await db.query(`
      SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS definition
      FROM pg_trigger WHERE tgrelid = 'public.progress_logs'::regclass AND NOT tgisinternal ORDER BY tgname COLLATE "C"
    `)).rows;
    const checkState = async () => (await db.exec(check)).find((result) => result.rows?.[0]?.policy_fingerprint).rows[0].status;
    const baseline = await getPolicies();
    const initialTriggers = await getTriggers();

    async function checkOrdinaryProgress() {
      await actAs(member);
      await assert.rejects(insert({ content: '担当外の通常進捗', score: 3 }), { code: '42501' });
      await assert.rejects(insert({ okr: null, content: 'OKRのない通常進捗' }), { code: '42501' });
      for (const actor of [owner, manager, admin]) {
        await actAs(actor);
        const { rows: [{ id }] } = await insert({ author: actor, content: '通常進捗', score: 3, rating: 3, status: 'ontrack' });
        assert.deepEqual((await db.query(
          "UPDATE progress_logs SET status = 'atrisk', score = 4, rating = 4 WHERE id = $1 RETURNING score, rating, status",
          [id],
        )).rows, [{ score: '4', rating: 4, status: 'atrisk' }]);
        assert.deepEqual((await remove(id)).rows, [{ id }]);
      }
      await resetRole();
    }

    await t.test('事前定義はPERMISSIVE 4本とRESTRICTIVE 3本で、一般社員を拒否する', async () => {
      assert.equal(baseline.filter((policy) => policy.permissive === 'PERMISSIVE').length, 4);
      assert.equal(baseline.filter((policy) => policy.permissive === 'RESTRICTIVE').length, 3);
      assert.equal(baseline.filter((policy) => String(policy.qual ?? policy.with_check).includes('rls_private.is_admin')).length, 3);
      assert.equal(await checkState(), 'ready_to_apply');
      await actAs(member);
      await assert.rejects(insert(), { code: '42501' });
      await resetRole();
      await checkOrdinaryProgress();
    });

    await t.test('RESTRICTIVE側だけの変更では、残ったPERMISSIVE側が一般社員の投稿を拒否する', async () => {
      const start = migration.indexOf('-- Preserve the permissive policies');
      const end = migration.indexOf('-- Only feedback may use');
      const restrictiveOnly = (migration.slice(0, start) + migration.slice(end)).replace(/COMMIT;\s*$/, '');
      await db.exec(restrictiveOnly);
      await actAs(member);
      await assert.rejects(insert(), { code: '42501' });
      await db.exec('ROLLBACK');
      assert.deepEqual(await getPolicies(), baseline);
      assert.deepEqual(await getTriggers(), initialTriggers);
    });

    await t.test('同じ件数でも条件変更を拒否し、追加ポリシーとガード停止でも一切変更しない', async () => {
      const driftCases = [
        [
          'ALTER POLICY progress_logs_update ON progress_logs USING (true)',
          `ALTER POLICY progress_logs_update ON progress_logs USING (${baseline.find((p) => p.policyname === 'progress_logs_update').qual})`,
          /policy definitions differ/,
        ],
        [
          'CREATE POLICY unexpected_read ON progress_logs FOR SELECT TO authenticated USING (true)',
          'DROP POLICY unexpected_read ON progress_logs',
          /policy definitions differ/,
        ],
        [
          'ALTER TABLE progress_logs DISABLE TRIGGER phase1_progress_logs_identity_guard',
          'ALTER TABLE progress_logs ENABLE TRIGGER phase1_progress_logs_identity_guard',
          /existing identity guard is inactive/,
        ],
      ];
      for (const [change, restore, message] of driftCases) {
        await db.exec(change);
        const changed = await getPolicies();
        const triggers = await getTriggers();
        assert.equal(await checkState(), 'review_required');
        await assert.rejects(db.exec(migration), message);
        await db.exec('ROLLBACK');
        assert.deepEqual(await getPolicies(), changed);
        assert.deepEqual(await getTriggers(), triggers);
        assert.equal((await db.query("SELECT to_regprocedure('public.stage5_feedback_identity_guard()') AS name")).rows[0].name, null);
        await db.exec(restore);
      }
      assert.deepEqual(await getPolicies(), baseline);
      assert.deepEqual(await getTriggers(), initialTriggers);
    });

    await t.test('適用後は両層の書き込み定義が変わり、閲覧定義と既存データは保持される', async () => {
      const existingRows = (await db.query('SELECT * FROM progress_logs ORDER BY id')).rows;
      await db.exec(migration);
      assert.equal(await checkState(), 'applied');
      const after = await getPolicies();
      assert.deepEqual(after.filter((policy) => policy.cmd === 'SELECT'), baseline.filter((policy) => policy.cmd === 'SELECT'));
      assert.equal(after.filter((policy, i) => policy.qual !== baseline[i].qual || policy.with_check !== baseline[i].with_check).length, 6);
      assert.deepEqual((await db.query('SELECT * FROM progress_logs ORDER BY id')).rows, existingRows);
      assert.deepEqual((await getTriggers()).filter((trigger) => trigger.tgname !== 'stage5_feedback_identity_guard'), initialTriggers);
    });

    await t.test('一般社員の本人投稿・本文編集・削除だけ成功し、他人と他社の記録を書き換えられない', async () => {
      await actAs(member);
      const { rows: [{ id }] } = await insert();
      assert.deepEqual((await db.query('SELECT id FROM progress_logs')).rows.map((row) => row.id).sort(), [id, existing, legacy].sort());
      assert.deepEqual((await updateContent(id, '[FB]本人の編集')).rows, [{ id }]);
      for (const protectedId of [existing, foreign, legacy]) {
        assert.deepEqual((await updateContent(protectedId, '[FB]変更')).rows, []);
        assert.deepEqual((await remove(protectedId)).rows, []);
      }
      await assert.rejects(insert({ author: owner }), { code: '42501' });
      await assert.rejects(insert({ company: companyB, okr: okrB }), { code: '42501' });
      await assert.rejects(insert({ okr: okrB }), { code: '42501' });
      await assert.rejects(insert({ okr: null }), { code: '42501' });
      await assert.rejects(db.query('UPDATE progress_logs SET company_id = $1 WHERE id = $2', [companyB, id]), { code: '42501' });
      await assert.rejects(db.query('UPDATE progress_logs SET okr_id = $1 WHERE id = $2', [okrA2, id]), { code: '42501' });
      assert.deepEqual((await remove(id)).rows, [{ id }]);
      await resetRole();
    });

    await t.test('記録種別の付け替え、進捗欄の書き込み、評点の登録と変更を拒否する', async () => {
      await actAs(member);
      const { rows: [{ id }] } = await insert();
      await assert.rejects(updateContent(id, '通常進捗に切り替える'), { code: '42501' });
      await assert.rejects(updateContent(id, '__META__:{}\n通常進捗に切り替える'), { code: '42501' });
      const normal = await insert({ okr: okrA2, content: '担当施策の通常進捗', score: 3 });
      await assert.rejects(updateContent(normal.rows[0].id, '[FB]フィードバックに切り替える'), { code: '42501' });
      for (const attemptedFields of [{ score: 5 }, { rating: 5 }, { status: 'ontrack' }, { progressText: '進捗' }, { helpRequest: '支援依頼' }]) {
        await assert.rejects(insert(attemptedFields), { code: '42501' });
      }
      for (const assignment of ["score = 5", "rating = 5", "status = 'ontrack'", "progress_text = '進捗'", "help_request = '支援依頼'"]) {
        await assert.rejects(db.query(`UPDATE progress_logs SET ${assignment} WHERE id = $1`, [id]), { code: '42501' });
      }
      await remove(id);
      await remove(normal.rows[0].id);
      await resetRole();
    });

    await t.test('通常進捗、管理職・管理者、過去の評点、service_role の保存経路を維持する', async () => {
      await checkOrdinaryProgress();
      for (const actor of [manager, admin]) {
        await actAs(actor);
        const { rows: [{ id }] } = await insert({ author: actor });
        assert.deepEqual((await updateContent(id, '[FB]本文編集')).rows, [{ id }]);
        assert.deepEqual((await remove(id)).rows, [{ id }]);
        assert.deepEqual((await remove(existing)).rows, []);
      }
      await actAs(admin);
      assert.deepEqual((await updateContent(legacy, '[FB]評点を残した本文')).rows, [{ id: legacy }]);
      assert.deepEqual((await db.query('SELECT score, rating FROM progress_logs WHERE id = $1', [legacy])).rows, [{ score: '4', rating: 4 }]);
      await resetRole();
      await db.exec('SET ROLE service_role');
      assert.deepEqual((await updateContent(legacy, '[FB]サービス経由の本文')).rows, [{ id: legacy }]);
      await resetRole();
    });

    await t.test('切り戻しは全ポリシー定義を元に戻し、投稿済みデータを保持する', async () => {
      await actAs(member);
      const { rows: [{ id }] } = await insert();
      await resetRole();
      const saved = (await db.query('SELECT * FROM progress_logs WHERE id = $1', [id])).rows;
      await db.exec('ALTER POLICY progress_logs_select ON progress_logs USING (false)');
      const changed = await getPolicies();
      await assert.rejects(db.exec(rollback), /policy definitions differ/);
      await db.exec('ROLLBACK');
      assert.deepEqual(await getPolicies(), changed);
      await db.exec('ALTER POLICY progress_logs_select ON progress_logs USING (rls_private.is_member(company_id))');
      await db.exec(rollback);
      assert.deepEqual(await getPolicies(), baseline);
      assert.deepEqual(await getTriggers(), initialTriggers);
      assert.equal(await checkState(), 'ready_to_apply');
      assert.deepEqual((await db.query('SELECT * FROM progress_logs WHERE id = $1', [id])).rows, saved);
      await actAs(member);
      await assert.rejects(insert(), { code: '42501' });
      assert.deepEqual((await updateContent(id, '[FB]切り戻し後の変更')).rows, []);
      assert.deepEqual((await remove(id)).rows, []);
      await resetRole();
      await db.exec(migration);
      assert.equal(await checkState(), 'applied');
      await actAs(member);
      assert.deepEqual((await remove(id)).rows, [{ id }]);
      await resetRole();
    });
  } finally {
    await db.close();
  }
});
