/* 分離したローカルSupabase（本番には接続しない）で、個人プロフィールのRLSを実際の認証と実際のREST経路で確認する。
 * 前提：ローカルSupabaseが起動し、既存スキーマ・適用済みマイグレーション・20261201_user_company_profiles.sql が適用済みであること。
 * 環境変数：SB_API_URL / SB_ANON_KEY / SB_SERVICE_KEY / SB_DB_CONTAINER（ローカルの値のみ。ログには出さない）。
 * 実行：node eval/db/local-supabase-verify.mjs */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const API = process.env.SB_API_URL;
const ANON = process.env.SB_ANON_KEY;
const SERVICE = process.env.SB_SERVICE_KEY;
const CONTAINER = process.env.SB_DB_CONTAINER;
if (!API || !ANON || !SERVICE || !CONTAINER) throw new Error('SB_API_URL / SB_ANON_KEY / SB_SERVICE_KEY / SB_DB_CONTAINER が必要です');
if (!/127\.0\.0\.1|localhost/.test(API)) throw new Error('ローカル以外のAPIには接続しません');

const PASSWORD = 'local-test-only-Passw0rd!';
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

function sql(text) {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], {
    input: text,
    encoding: 'utf8',
  }).trim();
}

async function rest(method, route, token, body, prefer) {
  const headers = { apikey: ANON, Authorization: `Bearer ${token ?? ANON}`, 'content-type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${API}/rest/v1/${route}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function admin(method, route, body) {
  const res = await fetch(`${API}/auth/v1/admin/${route}`, {
    method,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function createUser(email) {
  const r = await admin('POST', 'users', { email, password: PASSWORD, email_confirm: true });
  if (r.status >= 300) throw new Error(`create user failed ${r.status}`);
  const token = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  }).then((x) => x.json());
  return { id: r.json.id, token: token.access_token };
}

async function main() {
  const suffix = Date.now().toString(36);
  const U = {};
  for (const name of ['alice', 'bob', 'carol', 'mallory', 'dave', 'eve']) {
    U[name] = await createUser(`${name}-${suffix}@example.invalid`);
  }
  const A = (await sql(`insert into companies (name, created_by) values ('架空A社', '${U.alice.id}') returning id;`)).split('\n')[0];
  const B = (await sql(`insert into companies (name, created_by) values ('架空B社', '${U.carol.id}') returning id;`)).split('\n')[0];
  await sql(`
    insert into company_members (company_id, user_id, role) values
      ('${A}', '${U.alice.id}', 'member'),
      ('${A}', '${U.bob.id}', 'manager'),
      ('${A}', '${U.dave.id}', 'member'),
      ('${B}', '${U.carol.id}', 'member'),
      ('${B}', '${U.mallory.id}', 'admin');
    insert into strategy_data (company_id, strength) values ('${A}', '架空の強み');
    insert into user_company_profiles (user_id, company_id, position_category, job_title, responsibilities, consulting_style) values
      ('${U.alice.id}', '${A}', 'field_staff', '営業担当', '既存顧客の定期訪問', 'auto'),
      ('${U.bob.id}', '${A}', 'dept_manager', '営業部長', '部門の計画管理', 'concrete'),
      ('${U.dave.id}', '${A}', 'field_staff', '製造補助', '工程の記録', 'auto'),
      ('${U.carol.id}', '${B}', 'executive', '社長', '全社方針', 'collaborative'),
      ('${U.alice.id}', '${B}', 'other', '他社の名目', '所属していない企業の行', 'auto');
  `);

  const PROF = 'user_company_profiles';
  const rowsOf = (r) => (Array.isArray(r.json) ? r.json : []);

  // 本人は自分の行だけ読める
  let r = await rest('GET', `${PROF}?select=user_id,company_id&company_id=eq.${A}`, U.alice.token);
  check('本人：自企業の自分の行を読める', r.status === 200 && rowsOf(r).length === 1 && rowsOf(r)[0].user_id === U.alice.id, `status=${r.status}`);

  r = await rest('GET', `${PROF}?select=user_id&user_id=eq.${U.bob.id}`, U.alice.token);
  check('他人：同じ企業の他人の行は読めない', r.status === 200 && rowsOf(r).length === 0, `status=${r.status} rows=${rowsOf(r).length}`);

  r = await rest('GET', `${PROF}?select=user_id&company_id=eq.${B}`, U.alice.token);
  check('他企業：所属しない企業の行は読めない（自分の行でも）', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);

  r = await rest('GET', `${PROF}?select=user_id&company_id=eq.${A}`, U.carol.token);
  check('他企業の利用者：別企業の行は読めない', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);

  r = await rest('GET', `${PROF}?select=user_id&user_id=eq.${U.alice.id}`, U.mallory.token);
  check('他社の管理者でも、他人の個人プロフィールは読めない', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);

  r = await rest('GET', `${PROF}?select=user_id`, null);
  check('匿名：表に触れない（権限なし）', r.status >= 400, `status=${r.status}`);

  // 他人の行の更新・削除・作成は拒否（0件または403）
  r = await rest('PATCH', `${PROF}?user_id=eq.${U.bob.id}`, U.alice.token, { job_title: '改ざん' }, 'return=representation');
  const bobTitle = await sql(`select job_title from user_company_profiles where user_id='${U.bob.id}' and company_id='${A}';`);
  check('他人の更新：0件で、内容は変わらない', r.status === 200 && rowsOf(r).length === 0 && bobTitle === '営業部長', `status=${r.status} title=${bobTitle}`);

  r = await rest('DELETE', `${PROF}?user_id=eq.${U.bob.id}`, U.alice.token, null, 'return=representation');
  const bobCount = await sql(`select count(*) from user_company_profiles where user_id='${U.bob.id}';`);
  check('他人の削除：0件で、行は残る', r.status === 200 && rowsOf(r).length === 0 && bobCount === '1', `count=${bobCount}`);

  r = await rest('POST', PROF, U.alice.token, { user_id: U.bob.id, company_id: A, position_category: 'executive' }, 'return=representation');
  check('他人の名義での作成は拒否', r.status === 403 || r.status === 401, `status=${r.status} code=${r.json?.code ?? ''}`);

  r = await rest('POST', PROF, U.alice.token, { user_id: U.alice.id, company_id: B, position_category: 'executive' }, 'return=representation');
  check('所属しない企業への作成は拒否', r.status === 403 || r.status === 401, `status=${r.status}`);

  r = await rest('PATCH', `${PROF}?user_id=eq.${U.alice.id}&company_id=eq.${A}`, U.alice.token, { company_id: B }, 'return=representation');
  check('企業の付け替え（所属のない企業へ移す）は拒否', r.status === 403 || r.status === 401 || (r.status === 200 && rowsOf(r).length === 0), `status=${r.status}`);

  r = await rest('PATCH', `${PROF}?user_id=eq.${U.alice.id}&company_id=eq.${A}`, U.alice.token, { job_title: '営業リーダー' }, 'return=representation');
  check('本人は自分の行を更新できる', r.status === 200 && rowsOf(r).length === 1 && rowsOf(r)[0].job_title === '営業リーダー', `status=${r.status}`);

  r = await rest('PATCH', `${PROF}?user_id=eq.${U.alice.id}&company_id=eq.${A}`, U.alice.token, { responsibilities: 'あ'.repeat(1001) }, 'return=representation');
  check('文字数の上限（DB）：役割は1000文字を超えられない', r.status >= 400, `status=${r.status}`);

  // 権限昇格：所属の権限は本人が変えられない（company_members に本人の更新権限はない）
  r = await rest('PATCH', `company_members?user_id=eq.${U.alice.id}&company_id=eq.${A}`, U.alice.token, { role: 'admin' }, 'return=representation');
  const aliceRole = await sql(`select role from company_members where user_id='${U.alice.id}' and company_id='${A}';`);
  check('権限昇格：本人は自分の所属の権限を変えられない', aliceRole === 'member' && rowsOf(r).length === 0, `role=${aliceRole} status=${r.status}`);

  // 所属解除後：dave は自企業の行を読めず、書けない
  await sql(`delete from company_members where user_id='${U.dave.id}' and company_id='${A}';`);
  r = await rest('GET', `${PROF}?select=user_id&user_id=eq.${U.dave.id}`, U.dave.token);
  check('所属解除後：自分の行も読めない（AIにも渡らない）', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);
  r = await rest('PATCH', `${PROF}?user_id=eq.${U.dave.id}`, U.dave.token, { job_title: '再入力' }, 'return=representation');
  check('所属解除後：更新できない', r.status === 200 && rowsOf(r).length === 0, `status=${r.status}`);
  r = await rest('POST', PROF, U.dave.token, { user_id: U.dave.id, company_id: A, position_category: 'other' }, 'return=representation');
  check('所属解除後：新規の作成は拒否', r.status === 403 || r.status === 401, `status=${r.status}`);

  // 既存の閲覧権限が変わっていないこと（strategy_data・company_members）
  r = await rest('GET', `strategy_data?select=id&company_id=eq.${A}`, U.alice.token);
  check('既存：会社の一般メンバーは、自社の戦略を従来どおり読める', r.status === 200 && rowsOf(r).length === 1, `rows=${rowsOf(r).length}`);
  r = await rest('GET', `strategy_data?select=id&company_id=eq.${A}`, U.carol.token);
  check('既存：他社の利用者は戦略を読めない', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);
  r = await rest('GET', `company_members?select=user_id,role&company_id=eq.${A}`, U.alice.token);
  check('既存：所属の表は、本人の行だけが見える（従来どおり）', r.status === 200 && rowsOf(r).every((x) => x.user_id === U.alice.id), `rows=${rowsOf(r).length}`);

  // 本人による消去：所属のある企業の分は消せる。所属のない企業の分は、直接の削除では消せない（残存は報告事項）
  r = await rest('DELETE', `${PROF}?user_id=eq.${U.alice.id}&company_id=eq.${A}`, U.alice.token, null, 'return=representation');
  const aliceA = await sql(`select count(*) from user_company_profiles where user_id='${U.alice.id}' and company_id='${A}';`);
  check('本人：所属のある企業の自分の行は消せる', r.status === 200 && aliceA === '0', `remaining=${aliceA}`);
  r = await rest('DELETE', `${PROF}?user_id=eq.${U.alice.id}&company_id=eq.${B}`, U.alice.token, null, 'return=representation');
  const aliceB = await sql(`select count(*) from user_company_profiles where user_id='${U.alice.id}' and company_id='${B}';`);
  check('所属解除後の残り行：直接の削除では消せない（アプリのAPIは全企業分の消去を提供）', aliceB === '1', `remaining=${aliceB}`);

  // アカウント削除：利用者を削除すると、その利用者の個人プロフィールも消える
  await sql(`insert into user_company_profiles (user_id, company_id, position_category) values ('${U.eve.id}', '${A}', 'other');`);
  const before = await sql(`select count(*) from user_company_profiles where user_id='${U.eve.id}';`);
  const del = await admin('DELETE', `users/${U.eve.id}`);
  const after = await sql(`select count(*) from user_company_profiles where user_id='${U.eve.id}';`);
  check('アカウント削除：利用者の個人プロフィールも消える（外部キーの連鎖削除）', before === '1' && after === '0', `before=${before} after=${after} deleteStatus=${del.status}`);

  // 他の利用者の行は、本人の消去で影響を受けない
  const carolCount = await sql(`select count(*) from user_company_profiles where user_id='${U.carol.id}';`);
  check('他人の行は、本人の操作で影響を受けない', carolCount === '1', `carol=${carolCount}`);

  return results;
}

const out = await main();
const failed = out.filter((x) => !x.ok);
for (const x of out) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.ok ? '' : `  [${x.detail}]`}`);
console.log(`\n${out.length - failed.length}/${out.length} passed`);

const here = path.dirname(fileURLToPath(import.meta.url));
fs.writeFileSync(
  path.join(here, 'local-supabase-results.md'),
  `# ローカルSupabaseでのRLS検証（分離環境・架空データ）\n\n実行日時: ${new Date().toISOString()}\n\n` +
    out.map((x) => `- ${x.ok ? 'PASS' : 'FAIL'} ${x.name}${x.ok ? '' : `（${x.detail}）`}`).join('\n') +
    `\n\n${out.length - failed.length}/${out.length} passed\n`,
  'utf8',
);
process.exit(failed.length === 0 ? 0 : 1);
