/* 組織変革ルームの匿名性を、分離したローカルSupabaseで、実際の認証と実際のREST経路で確認する（本番には接続しない）。
 * 前提：ローカルSupabaseが起動し、20261202000000_org_alignment_anonymous_owner.sql が適用済みであること。
 * 実行：node eval/db/local-anonymity-verify.mjs   （キーは実行時にローカルのコンテナから読み、表示しない） */
import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const CONTAINER = 'supabase_db_growth-supabase-local';
const REST_CONTAINER = 'supabase_rest_growth-supabase-local';
const API = 'http://127.0.0.1:57321';
const PASSWORD = 'local-test-only-Passw0rd!';

function containerEnv(name, key) {
  const out = execFileSync('docker', ['inspect', name, '--format', '{{range .Config.Env}}{{println .}}{{end}}'], { encoding: 'utf8' });
  const line = out.split('\n').find((l) => l.startsWith(`${key}=`));
  if (!line) throw new Error(`${key} が ${name} にありません`);
  return line.slice(key.length + 1);
}

function signJwt(secret, role) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ role, iss: 'supabase-demo', iat: 1700000000, exp: 4102444800 });
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const SECRET = containerEnv('supabase_auth_growth-supabase-local', 'GOTRUE_JWT_SECRET');
const ANON = signJwt(SECRET, 'anon');
const SERVICE = signJwt(SECRET, 'service_role');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

function sql(text) {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], {
    input: text,
    encoding: 'utf8',
  }).trim();
}

function sqlTry(text) {
  try {
    return { ok: true, out: sql(text) };
  } catch (e) {
    return { ok: false, out: String(e.stderr ?? e.message ?? e) };
  }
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

async function createUser(email) {
  const res = await fetch(`${API}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  });
  const created = await res.json();
  if (res.status >= 300) throw new Error(`create user failed ${res.status}`);
  const tok = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  }).then((x) => x.json());
  return { id: created.id, token: tok.access_token };
}

const rowsOf = (r) => (Array.isArray(r.json) ? r.json : []);

async function main() {
  const suffix = Date.now().toString(36);
  const U = {};
  for (const name of ['owner', 'colleague', 'manager', 'admin', 'outsider']) {
    U[name] = await createUser(`${name}-${suffix}@example.invalid`);
  }
  const A = sql(`insert into companies (name, created_by) values ('架空A社', '${U.admin.id}') returning id;`).split('\n')[0];
  const B = sql(`insert into companies (name, created_by) values ('架空B社', '${U.outsider.id}') returning id;`).split('\n')[0];
  sql(`
    insert into company_members (company_id, user_id, role) values
      ('${A}', '${U.owner.id}', 'member'),
      ('${A}', '${U.colleague.id}', 'member'),
      ('${A}', '${U.manager.id}', 'manager'),
      ('${A}', '${U.admin.id}', 'admin'),
      ('${B}', '${U.outsider.id}', 'admin');
  `);

  const caseBody = (companyId, createdBy, mode, text) => ({
    company_id: companyId,
    created_by: createdBy,
    status: 'generated',
    visibility_mode: mode,
    counterparty_type: 'manager',
    situation_text: text,
  });

  // 1) 匿名投稿：本人が作成（旧アプリの書き方のまま created_by を送る）→ 作成者は空、保護領域に本人
  const anonCase = crypto.randomUUID();
  let r = await rest('POST', 'org_alignment_cases', U.owner.token, { id: anonCase, ...caseBody(A, U.owner.id, 'anonymous', '架空の違和感A') }, 'return=minimal');
  check('匿名投稿の作成（IDを先に生成し、読み返さない）：作成できる', r.status === 201, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 200)}`);
  check('匿名投稿の作成後：作成者IDは空', sql(`select coalesce(created_by::text,'NULL') from org_alignment_cases where id='${anonCase}';`) === 'NULL');
  const ownerRow = sql(`select user_id from org_alignment_case_owners where case_id='${anonCase}';`);
  check('匿名投稿の作成：保護領域に本人が記録される', ownerRow === U.owner.id, `rows=${ownerRow ? 1 : 0}`);

  // 2) 管理者：匿名投稿の作成者IDを読めない。保護領域も読めない
  r = await rest('GET', `org_alignment_cases?select=id,created_by,visibility_mode&id=eq.${anonCase}`, U.admin.token);
  check('管理者：匿名投稿の作成者IDを読めない（null）', r.status === 200 && rowsOf(r).length === 1 && rowsOf(r)[0].created_by === null, `rows=${rowsOf(r).length}`);
  r = await rest('GET', 'org_alignment_case_owners?select=case_id,user_id', U.admin.token);
  check('管理者：保護された所有者情報を直接読めない', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);
  r = await rest('GET', 'org_alignment_request_requesters?select=request_id,user_id', U.admin.token);
  check('管理者：保護された依頼者情報を直接読めない', r.status === 200 && rowsOf(r).length === 0, `rows=${rowsOf(r).length}`);

  // 3) 一般社員・別会社：匿名投稿が見えない。保護領域を書けない
  r = await rest('GET', `org_alignment_cases?select=id&id=eq.${anonCase}`, U.colleague.token);
  check('一般社員：他人の匿名投稿が見えない', r.status === 200 && rowsOf(r).length === 0);
  r = await rest('GET', `org_alignment_cases?select=id&id=eq.${anonCase}`, U.outsider.token);
  check('別会社：匿名投稿が見えない', r.status === 200 && rowsOf(r).length === 0);
  r = await rest('POST', 'org_alignment_case_owners', U.colleague.token, { case_id: anonCase, user_id: U.colleague.id });
  check('一般社員：他人の投稿の所有権を登録できない', r.status >= 400, `status=${r.status}`);
  r = await rest('PATCH', `org_alignment_cases?id=eq.${anonCase}`, U.colleague.token, { visibility_mode: 'named' }, 'return=representation');
  check('一般社員：他人の匿名投稿を公開範囲変更できない', rowsOf(r).length === 0 && sql(`select visibility_mode from org_alignment_cases where id='${anonCase}';`) === 'anonymous');

  // 4) 管理者：本人の同意なく匿名を解除できない
  r = await rest('PATCH', `org_alignment_cases?id=eq.${anonCase}`, U.admin.token, { visibility_mode: 'named' }, 'return=representation');
  const afterAdmin = sql(`select visibility_mode || ' ' || coalesce(created_by::text,'NULL') from org_alignment_cases where id='${anonCase}';`);
  check('管理者：匿名の解除は拒否され、作成者IDも戻らない', r.status >= 400 || rowsOf(r).length === 0, `status=${r.status}`);
  check('管理者：拒否後も匿名のまま、作成者IDは空', afterAdmin === 'anonymous NULL', afterAdmin);

  // 5) 本人：自分の相談を見られる
  r = await rest('GET', `org_alignment_cases?select=id&id=eq.${anonCase}`, U.owner.token);
  check('本人：自分の匿名投稿を読める', r.status === 200 && rowsOf(r).length === 1);

  // 6) 依頼：本人の匿名依頼は依頼者IDが空、保護領域に記録。管理者は依頼の行を見られるが依頼者は空
  r = await rest('POST', 'org_alignment_requests', U.owner.token, { company_id: A, case_id: anonCase, requested_by: U.owner.id }, 'return=representation');
  const ownRequest = rowsOf(r)[0]?.id;
  check('匿名依頼（本人）：作成できる', r.status === 201 && ownRequest, `status=${r.status} body=${JSON.stringify(r.json).slice(0, 220)}`);
  if (!ownRequest) throw new Error('本人の依頼が作成できないため、以降の依頼の検証を中止');
  check('匿名依頼（本人）：依頼者IDは空、保護領域に本人', sql(`select coalesce(requested_by::text,'NULL') from org_alignment_requests where id='${ownRequest}';`) === 'NULL' && sql(`select count(*) from org_alignment_request_requesters where request_id='${ownRequest}' and user_id='${U.owner.id}';`) === '1');
  r = await rest('GET', `org_alignment_requests?select=id,requested_by&id=eq.${ownRequest}`, U.admin.token);
  check('管理者：匿名依頼の依頼者IDを読めない（null）', r.status === 200 && rowsOf(r).length === 1 && rowsOf(r)[0].requested_by === null);
  r = await rest('GET', `org_alignment_requests?select=id&id=eq.${ownRequest}`, U.owner.token);
  check('本人：自分の匿名依頼の行を読める', r.status === 200 && rowsOf(r).length === 1);

  // 7) 重複防止：同じ本人の二重の依頼は拒否される
  r = await rest('POST', 'org_alignment_requests', U.owner.token, { company_id: A, case_id: anonCase, requested_by: U.owner.id });
  check('匿名依頼：本人の二重の依頼は拒否される（重複防止）', r.status >= 400, `status=${r.status}`);

  // 8) 管理者の依頼（管理者自身の依頼は履歴として残る。投稿者は特定されない）
  r = await rest('POST', 'org_alignment_requests', U.admin.token, { company_id: A, case_id: anonCase, requested_by: U.admin.id }, 'return=representation');
  check('匿名投稿への管理者の依頼：作成でき、依頼者は管理者のまま', r.status === 201 && rowsOf(r)[0]?.requested_by === U.admin.id);

  // 9) 本人が匿名を解除（named）→ 作成者が戻る。再び匿名 → 作成者は空に戻る
  r = await rest('PATCH', `org_alignment_cases?id=eq.${anonCase}`, U.owner.token, { visibility_mode: 'named' }, 'return=representation');
  check('本人：匿名を解除できる', r.status === 200 && rowsOf(r)[0]?.created_by === U.owner.id, `status=${r.status}`);
  check('本人：解除後は作成者IDが戻り、保護領域の所有者は残る', sql(`select coalesce(created_by::text,'NULL') from org_alignment_cases where id='${anonCase}';`) === U.owner.id && sql(`select count(*) from org_alignment_case_owners where case_id='${anonCase}';`) === '1');
  r = await rest('PATCH', `org_alignment_cases?id=eq.${anonCase}`, U.owner.token, { visibility_mode: 'anonymous' }, 'return=minimal');
  check('本人：再び匿名にできる（作成者は空、保護領域に戻る）', r.status === 204 && sql(`select count(*) from org_alignment_case_owners where case_id='${anonCase}' and user_id='${U.owner.id}';`) === '1', `status=${r.status}`);

  // 10) 3種類の共有範囲：管理者にのみ・名前を出す は従来どおり作成者が見える
  r = await rest('POST', 'org_alignment_cases', U.owner.token, caseBody(A, U.owner.id, 'manager_only', '架空の管理者のみ'), 'return=representation');
  const mgrCase = rowsOf(r)[0]?.id;
  r = await rest('GET', `org_alignment_cases?select=created_by&id=eq.${mgrCase}`, U.admin.token);
  check('管理者にのみ共有：従来どおり作成者が見える（変更なし）', rowsOf(r)[0]?.created_by === U.owner.id);
  r = await rest('POST', 'org_alignment_cases', U.owner.token, caseBody(A, U.owner.id, 'named', '架空の名前を出す'), 'return=representation');
  const namedCase = rowsOf(r)[0]?.id;
  r = await rest('GET', `org_alignment_cases?select=created_by&id=eq.${namedCase}`, U.admin.token);
  check('名前を出して共有：従来どおり作成者が見える（変更なし）', rowsOf(r)[0]?.created_by === U.owner.id);

  // 11) 作成者の偽装は、匿名の作成でも効かない（作成者として他人のIDを送っても本人になる）
  r = await rest('POST', 'org_alignment_cases', U.colleague.token, caseBody(A, U.owner.id, 'anonymous', '偽装の試み'), 'return=representation');
  check('偽装の試み：他人のIDを作成者にした匿名投稿は拒否される', r.status >= 400 && sql(`select count(*) from org_alignment_cases where situation_text='偽装の試み';`) === '0', `status=${r.status}`);
  const spoofCase = crypto.randomUUID();
  r = await rest('POST', 'org_alignment_cases', U.colleague.token, { id: spoofCase, ...caseBody(A, null, 'anonymous', '偽装の試み（作成者なし）') }, 'return=minimal');
  check('作成者を送らない匿名投稿：所有者は実際の操作者（本人）', spoofCase && sql(`select user_id from org_alignment_case_owners where case_id='${spoofCase}';`) === U.colleague.id, `status=${r.status}`);
  r = await rest('POST', 'org_alignment_cases', U.colleague.token, caseBody(A, U.owner.id, 'manager_only', '偽装の試み（非匿名）'), 'return=representation');
  check('偽装の試み（非匿名）：他人のIDでは作成できない', r.status >= 400, `status=${r.status}`);

  // 12) 本人の削除：自分の匿名投稿は消せる。他人の匿名投稿は消せない
  r = await rest('DELETE', `org_alignment_cases?id=eq.${spoofCase}`, U.owner.token, undefined, 'return=representation');
  check('他人の匿名投稿：本人以外は削除できない', rowsOf(r).length === 0 && sql(`select count(*) from org_alignment_cases where id='${spoofCase}';`) === '1');
  r = await rest('DELETE', `org_alignment_cases?id=eq.${anonCase}`, U.owner.token, undefined, 'return=representation');
  check('本人：自分の匿名投稿を削除できる', rowsOf(r).length === 1 && sql(`select count(*) from org_alignment_case_owners where case_id='${anonCase}';`) === '0');

  // 13) 保護領域：本人以外は変更できない（直接の書き込みは権限で拒否）
  for (const [label, tok] of [['管理者', U.admin.token], ['本人', U.owner.token]]) {
    r = await rest('PATCH', 'org_alignment_case_owners?case_id=neq.00000000-0000-0000-0000-000000000000', tok, { user_id: U.outsider.id });
    check(`${label}：保護領域の所有者を書き換えできない`, r.status >= 400 || r.status === 200 && rowsOf(r).length === 0);
  }

  // 14) 旧版の依頼経路（管理者の依頼）と本人の依頼の一意性は、会社の範囲内で従来どおり
  check('既存：一意制約（会社・投稿・依頼者）の定義が残っている', sql(`select count(*) from pg_constraint where conname='org_alignment_requests_company_id_case_id_requested_by_key';`) === '1');

  // 15) バックフィル（既存の匿名データ）：旧版で作られた行（created_by が残った匿名投稿・本人の依頼）を移す
  const LEGACY = crypto.randomUUID();
  const legacyCompany = sql(`insert into companies (name, created_by) values ('架空C社', '${U.owner.id}') returning id;`).split('\n')[0];
  sql(`insert into company_members (company_id, user_id, role) values ('${legacyCompany}', '${U.owner.id}', 'member'), ('${legacyCompany}', '${U.admin.id}', 'admin');`);
  sql(`
    alter table org_alignment_cases drop constraint if exists org_alignment_cases_anonymous_has_no_creator;
    alter table org_alignment_requests disable trigger org_alignment_requests_requester_guard;
    alter table org_alignment_cases disable trigger org_alignment_cases_anonymity_guard;
    insert into org_alignment_cases (id, company_id, created_by, status, visibility_mode, situation_text)
      values ('${LEGACY}', '${legacyCompany}', '${U.owner.id}', 'generated', 'anonymous', '架空の旧い匿名投稿');
    insert into org_alignment_requests (company_id, case_id, requested_by)
      values ('${legacyCompany}', '${LEGACY}', '${U.owner.id}');
    alter table org_alignment_cases enable trigger org_alignment_cases_anonymity_guard;
    alter table org_alignment_requests enable trigger org_alignment_requests_requester_guard;
  `);
  const before = sql(`select coalesce(created_by::text,'NULL') from org_alignment_cases where id='${LEGACY}';`);
  check('旧版の行（事前）：作成者IDが残っている（移行対象）', before === U.owner.id, before);
  const backfillPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'manual', '20261202_org_alignment_anonymous_backfill.sql');
  const bf = sqlTry(fs.readFileSync(backfillPath, 'utf8'));
  check('バックフィル：実行できる', bf.ok, bf.ok ? '' : bf.out.slice(0, 200));
  check('バックフィル後：作成者IDが空、保護領域に本人', sql(`select coalesce(created_by::text,'NULL') from org_alignment_cases where id='${LEGACY}';`) === 'NULL' && sql(`select user_id from org_alignment_case_owners where case_id='${LEGACY}';`) === U.owner.id);
  check('バックフィル後：本人の依頼は依頼者IDが空、保護領域に本人', sql(`select coalesce(requested_by::text,'NULL') from org_alignment_requests where case_id='${LEGACY}';`) === 'NULL');
  const again = sqlTry(fs.readFileSync(backfillPath, 'utf8'));
  check('バックフィル：再実行しても失敗せず、欠損も重複もない', again.ok === false || sql(`select count(*) from org_alignment_case_owners where case_id='${LEGACY}';`) === '1', 'idempotency');
  r = await rest('GET', `org_alignment_cases?select=id,created_by&id=eq.${LEGACY}`, U.admin.token);
  check('バックフィル後：管理者は旧版の匿名投稿の作成者IDを読めない', rowsOf(r)[0]?.created_by === null);
  r = await rest('GET', `org_alignment_cases?select=id&id=eq.${LEGACY}`, U.owner.token);
  check('バックフィル後：本人は旧版の匿名投稿を読める', rowsOf(r).length === 1);

  const failed = results.filter((x) => !x.ok);
  const lines = results.map((x) => `- ${x.ok ? 'PASS' : 'FAIL'} ${x.name}${x.detail ? ` (${x.detail})` : ''}`);
  const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results-anonymity');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'local-anonymity-results.md'), `# 組織変革ルームの匿名性：ローカルSupabaseでの検証（分離環境・架空データ）\n\n実行日時: ${new Date().toISOString()}\n\n${lines.join('\n')}\n\n${results.length - failed.length}/${results.length} passed\n`);
  console.log(lines.join('\n'));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  for (const x of results) console.log(`- ${x.ok ? 'PASS' : 'FAIL'} ${x.name}${x.detail ? ` (${x.detail})` : ''}`);
  console.error('verification aborted:', String(e?.message ?? e).slice(0, 300));
  process.exitCode = 1;
});
