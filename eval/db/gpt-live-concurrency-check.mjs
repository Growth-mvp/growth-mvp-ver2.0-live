// GPT-Live の利用枠・同時接続の上限が、並列の要求で超えないことを実 PostgreSQL（ローカルの Docker コンテナ）で確認する。
// 前提: docker コンテナ「gptlive-pg」（postgres:16、127.0.0.1 の 54329 のみ公開）に、standin.sql と
//       supabase/pending/20261209_gpt_live_quota.sql を適用済み。本番DBには接続しない。
// 実行: node eval/db/gpt-live-concurrency-check.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CONTAINER = 'gptlive-pg';
const S1 = '00000000-0000-4000-8000-0000000057a1';
const SECONDS = 1800;

async function psql(sql) {
  const { stdout } = await run('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}

async function newCompany() {
  const id = randomUUID();
  await psql(`insert into companies (id, name) values ('${id}', '並行試験') `);
  return id;
}

async function addMember(companyId, userId) {
  await psql(`insert into company_members (company_id, user_id, role) values ('${companyId}', '${userId}', 'member') on conflict do nothing`);
}

function reserveSql({ companyId, userId, requestId = randomUUID(), maxUser = 1, maxCompany = 5, monthlyUser = 3600, monthlyCompany = 36000 }) {
  return `set role service_role; select public.gpt_live_reserve('${randomUUID()}', '${requestId}', '${companyId}', '${userId}', '${S1}', ${SECONDS}, ${maxUser}, ${maxCompany}, ${monthlyUser}, ${monthlyCompany});`;
}

// 同じ時刻に始める（並列の psql プロセス）
async function parallel(jobs) {
  return Promise.all(jobs.map(async (sql) => (await psql(sql)).split('\n').pop()));
}

function tally(results) {
  const counts = {};
  for (const r of results) counts[r] = (counts[r] ?? 0) + 1;
  return counts;
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check('同じ利用者の並列の開始は、同時接続1件を超えない', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const results = await parallel(Array.from({ length: 20 }, () => reserveSql({ companyId: company, userId: user })));
  const counts = tally(results);
  assert.equal(counts.ok, 1, JSON.stringify(counts));
  assert.equal(counts.concurrency_user, 19, JSON.stringify(counts));
});

check('同じ企業の並列の開始は、企業の同時接続上限（5件）を超えない', async () => {
  const company = await newCompany();
  const users = Array.from({ length: 30 }, () => randomUUID());
  for (const u of users) await addMember(company, u);
  const results = await parallel(users.map((u) => reserveSql({ companyId: company, userId: u, maxUser: 5, maxCompany: 5 })));
  const counts = tally(results);
  assert.equal(counts.ok, 5, JSON.stringify(counts));
  assert.equal(counts.concurrency_company, 25, JSON.stringify(counts));
});

check('同じ利用者の並列の開始は、月間上限（2回分）を超えない', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const results = await parallel(Array.from({ length: 15 }, () => reserveSql({ companyId: company, userId: user, maxUser: 100, monthlyUser: SECONDS * 2 })));
  const counts = tally(results);
  assert.equal(counts.ok, 2, JSON.stringify(counts));
  assert.equal(counts.quota_user, 13, JSON.stringify(counts));
  const used = await psql(`select coalesce(sum(reserved_seconds),0) from public.gpt_live_sessions where user_id = '${user}'`);
  assert.equal(Number(used), SECONDS * 2);
});

check('同じ企業の並列の開始は、企業の月間上限（3回分）を超えない', async () => {
  const company = await newCompany();
  const users = Array.from({ length: 12 }, () => randomUUID());
  for (const u of users) await addMember(company, u);
  const results = await parallel(users.map((u) => reserveSql({ companyId: company, userId: u, maxUser: 5, maxCompany: 100, monthlyCompany: SECONDS * 3 })));
  const counts = tally(results);
  assert.equal(counts.ok, 3, JSON.stringify(counts));
  assert.equal(counts.quota_company, 9, JSON.stringify(counts));
});

check('同じ要求IDの並列の再送は、一度だけ計上される', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const requestId = randomUUID();
  const results = await parallel(Array.from({ length: 15 }, () => reserveSql({ companyId: company, userId: user, requestId, maxUser: 100 })));
  const counts = tally(results);
  assert.equal(counts.ok, 1, JSON.stringify(counts));
  assert.equal(counts.duplicate, 14, JSON.stringify(counts));
  const rows = await psql(`select count(*) from public.gpt_live_sessions where user_id = '${user}'`);
  assert.equal(Number(rows), 1);
});

check('同じ利用者が二つの企業へ並列に開始しても、同時接続1件を超えない', async () => {
  const companyA = await newCompany();
  const companyB = await newCompany();
  const user = randomUUID();
  await addMember(companyA, user);
  await addMember(companyB, user);
  const jobs = Array.from({ length: 10 }, (_, i) => reserveSql({ companyId: i % 2 === 0 ? companyA : companyB, userId: user }));
  const counts = tally(await parallel(jobs));
  assert.equal(counts.ok, 1, JSON.stringify(counts));
});

async function reserveOnce(company, user, overrides = {}) {
  const reservationId = randomUUID();
  const sql = `set role service_role; select public.gpt_live_reserve('${reservationId}', '${randomUUID()}', '${company}', '${user}', '${S1}', ${SECONDS}, ${overrides.maxUser ?? 5}, ${overrides.maxCompany ?? 100}, ${overrides.monthlyUser ?? 36000}, ${overrides.monthlyCompany ?? 360000});`;
  const result = (await psql(sql)).split('\n').pop();
  assert.equal(result, 'ok');
  return reservationId;
}

async function settleSql(reservationId, user, actual) {
  return (await psql(`set role service_role; select public.gpt_live_settle('${reservationId}', '${user}', ${actual === null ? 'null' : actual});`)).split('\n').pop();
}

check('同じ予約の並列の精算は、一度だけ返金される', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const reservationId = await reserveOnce(company, user);
  const results = await parallel(Array.from({ length: 10 }, () => `set role service_role; select public.gpt_live_settle('${reservationId}', '${user}', 180);`));
  const counts = tally(results);
  assert.equal(counts.settled, 1, JSON.stringify(counts));
  assert.equal(counts.already_settled, 9, JSON.stringify(counts));
  const released = await psql(`select released_seconds from public.gpt_live_sessions where reservation_id = '${reservationId}'`);
  assert.equal(Number(released), SECONDS - 180);
});

check('精算後は同時接続の枠が空き、実際の利用分だけが月間枠に残る', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const first = await reserveOnce(company, user, { monthlyUser: 3600 });
  assert.equal(await settleSql(first, user, 60), 'settled');
  assert.equal(await settleSql(first, user, 60), 'already_settled');
  assert.equal((await psql(`set role service_role; select public.gpt_live_reserve('${randomUUID()}', '${randomUUID()}', '${company}', '${user}', '${S1}', ${SECONDS}, 1, 100, 3600, 36000);`)).split('\n').pop(), 'ok');
  const third = await psql(`set role service_role; select public.gpt_live_reserve('${randomUUID()}', '${randomUUID()}', '${company}', '${user}', '${S1}', ${SECONDS}, 1, 100, 3600, 36000);`);
  assert.equal(third.split('\n').pop(), 'concurrency_user');
  const used = await psql(`select coalesce(sum(reserved_seconds - released_seconds),0) from public.gpt_live_sessions where user_id = '${user}'`);
  assert.equal(Number(used), 60 + SECONDS);
});

check('終了を確認できない予約は、同時接続の枠を期限まで占有し、全額を計上する', async () => {
  const company = await newCompany();
  const user = randomUUID();
  await addMember(company, user);
  const reservationId = await reserveOnce(company, user);
  assert.equal(await settleSql(reservationId, user, null), 'unconfirmed');
  const next = (await psql(`set role service_role; select public.gpt_live_reserve('${randomUUID()}', '${randomUUID()}', '${company}', '${user}', '${S1}', ${SECONDS}, 1, 100, 36000, 360000);`)).split('\n').pop();
  assert.equal(next, 'concurrency_user');
  const used = await psql(`select coalesce(sum(reserved_seconds - released_seconds),0) from public.gpt_live_sessions where user_id = '${user}'`);
  assert.equal(Number(used), SECONDS);
  // 後から確認できた場合は精算できる
  assert.equal(await settleSql(reservationId, user, 120), 'settled');
});

check('他の利用者は予約を精算できず、予約の結び付けは一度だけ成功する', async () => {
  const company = await newCompany();
  const owner = randomUUID();
  const other = randomUUID();
  await addMember(company, owner);
  await addMember(company, other);
  const reservationId = await reserveOnce(company, owner);
  assert.equal(await settleSql(reservationId, other, 10), 'not_found');
  const bindResults = await parallel(Array.from({ length: 8 }, (_, i) => `set role service_role; select public.gpt_live_bind_session('${reservationId}', '${owner}', 'sess_${i}');`));
  const counts = tally(bindResults);
  assert.equal(counts.t, 1, JSON.stringify(counts));
  assert.equal(counts.f, 7, JSON.stringify(counts));
});

async function psqlExpectDenied(sql) {
  try {
    await psql(sql);
  } catch (error) {
    return String(error.stderr ?? error.message);
  }
  return '';
}

check('所属していない企業では予約も精算もできず、利用は計上されない', async () => {
  const company = await newCompany();
  const outsider = randomUUID();
  const result = (await psql(`set role service_role; select public.gpt_live_reserve('${randomUUID()}', '${randomUUID()}', '${company}', '${outsider}', '${S1}', ${SECONDS}, 5, 100, 36000, 360000);`)).split('\n').pop();
  assert.equal(result, 'forbidden');
  const rows = await psql(`select count(*) from public.gpt_live_sessions where user_id = '${outsider}'`);
  assert.equal(Number(rows), 0);
});

check('anon と authenticated は、表も予約・結び付け・精算の関数も使えない', async () => {
  for (const role of ['anon', 'authenticated']) {
    const table = await psqlExpectDenied(`set role ${role}; select count(*) from public.gpt_live_sessions;`);
    assert.match(table, /permission denied/, `${role}: 表`);
    const reserve = await psqlExpectDenied(`set role ${role}; select public.gpt_live_reserve('${randomUUID()}', '${randomUUID()}', '${randomUUID()}', '${randomUUID()}', '${S1}', ${SECONDS}, 1, 1, 1, 1);`);
    assert.match(reserve, /permission denied/, `${role}: 予約関数`);
    const bind = await psqlExpectDenied(`set role ${role}; select public.gpt_live_bind_session('${randomUUID()}', '${randomUUID()}', 'sess_x');`);
    assert.match(bind, /permission denied/, `${role}: 結び付け関数`);
    const settle = await psqlExpectDenied(`set role ${role}; select public.gpt_live_settle('${randomUUID()}', '${randomUUID()}', 1);`);
    assert.match(settle, /permission denied/, `${role}: 精算関数`);
  }
});

let failed = 0;
for (const { name, fn } of checks) {
  const started = Date.now();
  try {
    await fn();
    console.log(`PASS ${name}（${Date.now() - started} ms）`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n  ${error.message.split('\n').slice(0, 4).join('\n  ')}`);
  }
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
if (failed > 0) process.exit(1);
