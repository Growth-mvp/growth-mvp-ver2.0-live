/* 本番と同じサーバー（next start）を、分離したローカルSupabaseに向けて動かし、個人プロフィールのAPIとAI相談の入口を確認する。
 * 本番には接続しない。架空の利用者・企業だけを使う。
 * 前提：ローカルSupabase（既存スキーマ＋適用済みマイグレーション）と、ローカルのサーバー（既定 http://127.0.0.1:3100）が起動していること。
 * 環境変数：SB_API_URL / SB_ANON_KEY / SB_SERVICE_KEY / SB_DB_CONTAINER / APP_URL（ローカルのみ。ログには出さない）。 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SB = process.env.SB_API_URL;
const ANON = process.env.SB_ANON_KEY;
const SERVICE = process.env.SB_SERVICE_KEY;
const CONTAINER = process.env.SB_DB_CONTAINER;
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3100';
if (!SB || !ANON || !SERVICE || !CONTAINER) throw new Error('SB_API_URL / SB_ANON_KEY / SB_SERVICE_KEY / SB_DB_CONTAINER が必要です');
if (!/127\.0\.0\.1|localhost/.test(SB) || !/127\.0\.0\.1|localhost/.test(APP)) throw new Error('ローカル以外には接続しません');

const PASSWORD = 'local-test-only-Passw0rd!';
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

function sql(text) {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], {
    input: text,
    encoding: 'utf8',
  }).trim();
}

async function createUser(email) {
  const r = await fetch(`${SB}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  });
  const u = await r.json();
  const t = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  }).then((x) => x.json());
  return { id: u.id, token: t.access_token };
}

async function api(method, route, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${APP}${route}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function main() {
  const suffix = Date.now().toString(36);
  const frank = await createUser(`frank-${suffix}@example.invalid`);
  const grace = await createUser(`grace-${suffix}@example.invalid`);
  const A = sql(`insert into companies (name, created_by) values ('架空A2社', '${frank.id}') returning id;`).split('\n')[0];
  const B = sql(`insert into companies (name, created_by) values ('架空B2社', '${grace.id}') returning id;`).split('\n')[0];
  const S = sql(`insert into strategy_data (company_id, strength) values ('${A}', '架空の強み') returning id;`).split('\n')[0];
  sql(`
    insert into company_members (company_id, user_id, role) values
      ('${A}', '${frank.id}', 'member'),
      ('${B}', '${grace.id}', 'admin');
    insert into user_company_profiles (user_id, company_id, position_category, job_title, responsibilities, consulting_style) values
      ('${frank.id}', '${A}', 'field_staff', '営業担当', '既存顧客の定期訪問', 'auto'),
      ('${frank.id}', '${B}', 'other', '所属のない企業の名目', '所属解除後に残る行', 'auto');
  `);

  // 本人の参照・更新（所属のある企業）
  let r = await api('GET', `/api/personal-profile?companyId=${A}`, frank.token);
  check('API：本人は自企業の自分のプロフィールを読める', r.status === 200 && r.json?.profile?.jobTitle === '営業担当', `status=${r.status}`);

  r = await api('GET', `/api/personal-profile?companyId=${B}`, frank.token);
  check('API：所属のない企業の行は読めない（403）', r.status === 403, `status=${r.status}`);

  r = await api('GET', `/api/personal-profile?companyId=${A}`, null);
  check('API：未ログインは拒否（401）', r.status === 401, `status=${r.status}`);

  r = await api('PUT', '/api/personal-profile', frank.token, {
    companyId: A, positionCategory: 'field_staff', jobTitle: '営業担当（API検証）', responsibilities: null, consultingStyle: 'auto',
  });
  check('API：本人は自企業の内容を更新できる', r.status === 200, `status=${r.status}`);

  r = await api('PUT', '/api/personal-profile', frank.token, {
    companyId: A, positionCategory: 'executive', userId: grace.id,
  });
  check('API：他人の名義の指定は拒否（入力の余分な項目を受けない）', r.status === 400, `status=${r.status}`);

  r = await api('PUT', '/api/personal-profile', frank.token, {
    companyId: A, positionCategory: 'executive', role: 'admin',
  });
  check('API：権限に当たる項目（role）は受けない（自己申告の権限昇格を防ぐ）', r.status === 400, `status=${r.status}`);
  const roleNow = sql(`select role from company_members where user_id='${frank.id}' and company_id='${A}';`);
  check('API：所属の権限は変わっていない', roleNow === 'member', `role=${roleNow}`);

  // AI相談の入口（所属がある間は、相談の経路に入る。OpenAIは架空の鍵のため先で失敗してよい）
  r = await api('POST', '/api/ask-ceo-agent', frank.token, {
    userId: frank.id, strategyId: S, companyId: A, messages: [{ role: 'user', content: '私は今、何を優先すべきですか？' }],
  });
  check('AI相談：所属のある間は相談の経路に入る（403ではない）', r.status !== 403 && r.status !== 401, `status=${r.status}`);

  // 所属解除後：参照・AI提供・更新は止まる
  sql(`delete from company_members where user_id='${frank.id}' and company_id='${A}';`);
  r = await api('GET', `/api/personal-profile?companyId=${A}`, frank.token);
  check('所属解除後：自分の内容も参照できない（403）', r.status === 403, `status=${r.status}`);

  r = await api('PUT', '/api/personal-profile', frank.token, { companyId: A, positionCategory: 'other' });
  check('所属解除後：更新できない（403）', r.status === 403, `status=${r.status}`);

  r = await api('POST', '/api/ask-ceo-agent', frank.token, {
    userId: frank.id, strategyId: S, companyId: A, messages: [{ role: 'user', content: '私は今、何を優先すべきですか？' }],
  });
  check('所属解除後：AI相談に入れない（個人プロフィールもAIに渡らない）', r.status === 403, `status=${r.status}`);

  // 所属解除後の消去手段：全企業分の消去（所属の有無に関わらず、本人の行だけ）
  r = await api('DELETE', '/api/personal-profile?scope=all', frank.token);
  const left = sql(`select count(*) from user_company_profiles where user_id='${frank.id}';`);
  check('所属解除後：全企業分の消去で、所属のない企業の行も消せる', r.status === 200 && left === '0', `status=${r.status} deleted=${r.json?.deleted} remaining=${left}`);

  // 他の利用者の行は影響を受けない
  const graceRows = sql(`select count(*) from user_company_profiles where user_id='${grace.id}';`);
  r = await api('GET', `/api/personal-profile?companyId=${B}`, grace.token);
  check('他人：別の利用者の消去の影響を受けない', graceRows === '0' && r.status === 200 && r.json?.profile === null, `grace_rows=${graceRows} status=${r.status}`);

  return results;
}

const out = await main();
const failed = out.filter((x) => !x.ok);
for (const x of out) console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.ok ? '' : `  [${x.detail}]`}`);
console.log(`\n${out.length - failed.length}/${out.length} passed`);

const here = path.dirname(fileURLToPath(import.meta.url));
fs.writeFileSync(
  path.join(here, 'local-api-results.md'),
  `# 個人プロフィールAPI・AI相談の入口の検証（分離環境・架空データ）\n\n実行日時: ${new Date().toISOString()}\n\n` +
    out.map((x) => `- ${x.ok ? 'PASS' : 'FAIL'} ${x.name}${x.ok ? '' : `（${x.detail}）`}`).join('\n') +
    `\n\n${out.length - failed.length}/${out.length} passed\n`,
  'utf8',
);
process.exit(failed.length === 0 ? 0 : 1);
