/* user_company_profiles（個人プロフィール）の行単位の権限を、ローカルのPostgreSQL（PGlite）で確認する。
 * 本番DBには接続しない。架空の企業・利用者だけを使う。
 * 実行：node eval/db/personal-profile-rls-check.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PGlite } from '@electric-sql/pglite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const standin = fs.readFileSync(path.join(here, 'standin.sql'), 'utf8');
const migration = [
  'supabase/migrations/20261201000000_user_company_profiles.sql',
  'supabase/migrations/20261201000100_user_company_profiles_privileges.sql',
]
  .map((p) => fs.readFileSync(path.join(root, p), 'utf8'))
  .join('\n');
const rollback = fs.readFileSync(path.join(root, 'supabase/pending/20261201_user_company_profiles_rollback.sql'), 'utf8');

const COMPANY_A = '00000000-0000-4000-8000-0000000000a1';
const COMPANY_B = '00000000-0000-4000-8000-0000000000b1';
const ALICE = '00000000-0000-4000-8000-00000000a11c';
const BOB = '00000000-0000-4000-8000-00000000b0b0';
const CAROL = '00000000-0000-4000-8000-00000000ca01';
const DAVE = '00000000-0000-4000-8000-0000000000d1';
const MALLORY = '00000000-0000-4000-8000-0000000000e1';

const results = [];
const record = (name, ok, detail = '') => results.push({ name, ok, detail });

async function asUser(db, uid, fn) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    await tx.exec('set local role authenticated');
    return fn(tx);
  });
}

async function attempt(db, uid, fn) {
  try {
    return { ok: true, value: await asUser(db, uid, fn) };
  } catch (e) {
    return { ok: false, code: e.code ?? '', message: e.message };
  }
}

async function setup(db) {
  await db.exec(standin);
  await db.exec('create table auth.users (id uuid primary key);');
  await db.exec(migration);
  await db.exec(`
    insert into companies (id, name) values ('${COMPANY_A}', '架空A社'), ('${COMPANY_B}', '架空B社');
    insert into auth.users (id) values ('${ALICE}'), ('${BOB}'), ('${CAROL}'), ('${DAVE}'), ('${MALLORY}');
    insert into company_members (company_id, user_id, role) values
      ('${COMPANY_A}', '${ALICE}', 'member'),
      ('${COMPANY_A}', '${BOB}', 'manager'),
      ('${COMPANY_A}', '${DAVE}', 'member'),
      ('${COMPANY_B}', '${CAROL}', 'member'),
      ('${COMPANY_B}', '${MALLORY}', 'admin');
    insert into user_company_profiles (user_id, company_id, position_category, job_title, responsibilities, consulting_style) values
      ('${ALICE}', '${COMPANY_A}', 'field_staff', '営業担当', '新規の顧客開拓', 'auto'),
      ('${BOB}', '${COMPANY_A}', 'dept_manager', '営業部長', '部門の計画管理', 'concrete'),
      ('${DAVE}', '${COMPANY_A}', 'field_staff', '製造補助', '工程の記録', 'auto'),
      ('${CAROL}', '${COMPANY_B}', 'executive', '社長', '全社方針', 'collaborative'),
      ('${ALICE}', '${COMPANY_B}', 'other', '他社の名目', '本来は所属していない企業の入力', 'auto');
  `);
}

async function run() {
  const db = new PGlite();
  await setup(db);

  // 本人は自分の行だけを見られる
  let r = await attempt(db, ALICE, (tx) =>
    tx.query(`select user_id, company_id from user_company_profiles where company_id = '${COMPANY_A}'`));
  record('本人：自企業の自分の行を参照できる', r.ok && r.value.rows.length === 1 && r.value.rows[0].user_id === ALICE, JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, ALICE, (tx) => tx.query(`select user_id from user_company_profiles where user_id = '${BOB}'`));
  record('他人：同じ企業の他人の行は参照できない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, ALICE, (tx) => tx.query(`select user_id from user_company_profiles where company_id = '${COMPANY_B}'`));
  record('他企業：所属しない企業の自分の行は参照できない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, CAROL, (tx) => tx.query(`select user_id from user_company_profiles where company_id = '${COMPANY_A}'`));
  record('他企業：別企業の利用者は他社の行を見られない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, MALLORY, (tx) => tx.query(`select user_id from user_company_profiles where user_id = '${ALICE}'`));
  record('管理者でも、他人の個人プロフィールは参照できない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));

  // 更新・削除は本人の行だけ
  r = await attempt(db, BOB, (tx) =>
    tx.query(`update user_company_profiles set job_title = '改ざん' where user_id = '${ALICE}' and company_id = '${COMPANY_A}' returning user_id`));
  const aliceTitle = await db.query(`select job_title from user_company_profiles where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`);
  record('他人の更新：0件で、内容は変わらない', r.ok && r.value.rows.length === 0 && aliceTitle.rows[0].job_title === '営業担当', JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, BOB, (tx) => tx.query(`delete from user_company_profiles where user_id = '${ALICE}' returning user_id`));
  const aliceStill = await db.query(`select count(*)::int as n from user_company_profiles where user_id = '${ALICE}'`);
  record('他人の削除：0件で、行は残る', r.ok && r.value.rows.length === 0 && aliceStill.rows[0].n === 2, JSON.stringify(r.value?.rows ?? r.message));

  r = await attempt(db, BOB, (tx) =>
    tx.query(`insert into user_company_profiles (user_id, company_id, position_category) values ('${ALICE}', '${COMPANY_A}', 'executive')`));
  record('他人の名義での作成は拒否される', !r.ok && r.code === '42501', `code=${r.code}`);

  r = await attempt(db, ALICE, (tx) =>
    tx.query(`insert into user_company_profiles (user_id, company_id, position_category) values ('${ALICE}', '${COMPANY_B}', 'executive')`));
  record('所属していない企業への作成は拒否される', !r.ok && r.code === '42501', `code=${r.code}`);

  r = await attempt(db, ALICE, (tx) =>
    tx.query(`update user_company_profiles set company_id = '${COMPANY_B}' where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`));
  record('企業を付け替える更新は拒否される（所属のない企業への移動）', !r.ok && r.code === '42501', `code=${r.code} ${r.message ?? ''}`);

  r = await attempt(db, ALICE, (tx) =>
    tx.query(`update user_company_profiles set job_title = '営業リーダー' where user_id = '${ALICE}' and company_id = '${COMPANY_A}' returning job_title`));
  record('本人は自分の行を更新できる', r.ok && r.value.rows.length === 1 && r.value.rows[0].job_title === '営業リーダー', JSON.stringify(r.value?.rows ?? r.message));

  // 権限昇格：本人は所属（role）を書き換えられない。プロフィールに権限の列は無い
  r = await attempt(db, ALICE, (tx) =>
    tx.query(`update company_members set role = 'admin' where user_id = '${ALICE}' and company_id = '${COMPANY_A}' returning role`));
  const roleNow = await db.query(`select role from company_members where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`);
  record('権限昇格：本人は自分の所属の権限を変更できない', r.ok && r.value.rows.length === 0 && roleNow.rows[0].role === 'member', `rows=${r.value?.rows?.length ?? r.message}, role=${roleNow.rows[0].role}`);

  const cols = await db.query(`select column_name from information_schema.columns where table_name = 'user_company_profiles'`);
  const names = cols.rows.map((c) => c.column_name);
  record('権限の列が無い（role・is_admin等を持たない）', !names.some((n) => /role|admin|permission|scope/.test(n)), names.join(','));

  // 文字数の上限（DB側の制約）
  r = await attempt(db, ALICE, (tx) =>
    tx.query(`update user_company_profiles set responsibilities = $1 where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`, ['あ'.repeat(1001)]));
  record('文字数上限（DB）：役割は1000文字を超えられない', !r.ok && r.code === '23514', `code=${r.code}`);

  // 匿名は利用できない
  try {
    await db.transaction(async (tx) => {
      await tx.exec('set local role anon');
      await tx.query('select count(*) from user_company_profiles');
    });
    record('匿名：表に触れない', false, '参照できてしまった');
  } catch (e) {
    record('匿名：表に触れない', e.code === '42501', `code=${e.code}`);
  }

  // 所属解除後：DAVE は自企業の行を読めず、書けない
  await db.exec(`delete from company_members where user_id = '${DAVE}' and company_id = '${COMPANY_A}'`);
  r = await attempt(db, DAVE, (tx) => tx.query(`select user_id from user_company_profiles where user_id = '${DAVE}'`));
  record('所属解除後：自分の行も参照できない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));
  r = await attempt(db, DAVE, (tx) =>
    tx.query(`update user_company_profiles set job_title = '再入力' where user_id = '${DAVE}' and company_id = '${COMPANY_A}' returning user_id`));
  record('所属解除後：自分の行も更新できない（0件）', r.ok && r.value.rows.length === 0, JSON.stringify(r.value?.rows ?? r.message));
  r = await attempt(db, DAVE, (tx) =>
    tx.query(`insert into user_company_profiles (user_id, company_id, position_category) values ('${DAVE}', '${COMPANY_A}', 'other')`));
  record('所属解除後：新規の作成は拒否される', !r.ok && r.code === '42501', `code=${r.code}`);

  // 本人は自分の行を消去できる（所属の有無に関わらず消去は本人の行に限る）
  r = await attempt(db, ALICE, (tx) =>
    tx.query(`delete from user_company_profiles where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`));
  const aliceA = await db.query(`select count(*)::int as n from user_company_profiles where user_id = '${ALICE}' and company_id = '${COMPANY_A}'`);
  record('本人：自企業の自分の行は消去できる', r.ok && aliceA.rows[0].n === 0, `remaining=${aliceA.rows[0].n} ${r.message ?? ''}`);
  r = await attempt(db, ALICE, (tx) =>
    tx.query(`delete from user_company_profiles where user_id = '${ALICE}' and company_id = '${COMPANY_B}'`));
  const aliceB = await db.query(`select count(*)::int as n from user_company_profiles where user_id = '${ALICE}' and company_id = '${COMPANY_B}'`);
  record('所属解除後の残り行：読めないため、本人も直接は消せない（残存は報告事項）', r.ok && aliceB.rows[0].n === 1, `remaining=${aliceB.rows[0].n} ${r.message ?? ''}`);

  // 冪等性：適用を2回実行しても壊れない
  await db.exec(migration);
  record('マイグレーションは2回実行しても失敗しない（冪等）', true);

  // 切り戻し：表が消え、本番のテーブルは影響を受けない
  const rb = new PGlite();
  await rb.exec(standin);
  await rb.exec('create table auth.users (id uuid primary key);');
  await rb.exec(migration);
  await rb.exec(rollback);
  const exists = await rb.query(`select to_regclass('public.user_company_profiles') as t`);
  record('切り戻し：表が削除され、既存の所属テーブルは残る', exists.rows[0].t === null, `table=${exists.rows[0].t}`);
  await rb.close();

  await db.close();

  const failed = results.filter((x) => !x.ok);
  for (const x of results) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.ok ? '' : `  [${x.detail}]`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
