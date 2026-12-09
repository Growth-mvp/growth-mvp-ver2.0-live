// GPT-Live の利用枠・同時接続・終了記録の SQL を、PGlite（ローカル）で確認する。本番DBには接続しない。
// 実行: node eval/db/gpt-live-quota-check.mjs
// 注意: PGlite は単一の接続で動くため、並行する要求の競合はここでは再現できない（advisory lock の確認は別途、実DBで行う）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const read = (relative) => fs.readFile(new URL(`../../${relative}`, import.meta.url), 'utf8');

const S1 = '00000000-0000-4000-8000-0000000057a1';
const SECONDS = 1800;
const BASE = { maxUserOpen: 1, maxCompanyOpen: 5, monthlyUser: 3600, monthlyCompany: 36000 };

const db = new PGlite();
await db.exec(await read('eval/db/standin.sql'));
await db.exec("do $$ begin if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if; end $$;");
await db.exec(await read('supabase/pending/20261209_gpt_live_quota.sql'));

let company = null;

async function asService(run) {
  await db.exec('reset role; set role service_role;');
  return run();
}
async function asSuper(run) {
  await db.exec('reset role;');
  try {
    return await run();
  } finally {
    await db.exec('set role service_role;');
  }
}
async function newCompany() {
  const id = randomUUID();
  await asSuper(() => db.query('insert into companies (id, name) values ($1, $2)', [id, 'テスト企業']));
  return id;
}
async function addMember(companyId, userId) {
  await asSuper(() => db.query("insert into company_members (company_id, user_id, role) values ($1, $2, 'member') on conflict do nothing", [companyId, userId]));
}
async function reserve(userId, companyId, overrides = {}, requestId = randomUUID()) {
  const reservationId = randomUUID();
  const limits = { ...BASE, ...overrides };
  if (overrides.member !== false) await addMember(companyId, userId);
  const result = await db.query(
    'select public.gpt_live_reserve($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r',
    [reservationId, requestId, companyId, userId, S1, SECONDS, limits.maxUserOpen, limits.maxCompanyOpen, limits.monthlyUser, limits.monthlyCompany],
  );
  return { reservationId, requestId, result: result.rows[0].r };
}
async function close(reservationId, userId) {
  const result = await db.query('select public.gpt_live_close($1, $2) as c', [reservationId, userId]);
  return result.rows[0].c;
}
async function monthlyUsed(userId) {
  return asSuper(async () => {
    const result = await db.query(
      "select coalesce(sum(reserved_seconds), 0)::int as s from public.gpt_live_sessions where user_id = $1 and created_at >= date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'",
      [userId],
    );
    return result.rows[0].s;
  });
}
async function rowCount(userId) {
  return asSuper(async () => (await db.query('select count(*)::int as n from public.gpt_live_sessions where user_id = $1', [userId])).rows[0].n);
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check('最初の予約は成功し、月間利用に最大時間が計上される', async () => {
  const user = randomUUID();
  const { result } = await asService(() => reserve(user, company));
  assert.equal(result, 'ok');
  assert.equal(await monthlyUsed(user), SECONDS);
});

check('同じ利用者は、開いている予約があると同時接続で拒否される', async () => {
  const user = randomUUID();
  await asService(() => reserve(user, company));
  const { result } = await asService(() => reserve(user, company));
  assert.equal(result, 'concurrency_user');
  assert.equal(await monthlyUsed(user), SECONDS);
});

check('企業の同時接続上限に達すると拒否される', async () => {
  const limits = { maxCompanyOpen: 2, maxUserOpen: 5 };
  await asService(() => reserve(randomUUID(), company, limits));
  await asService(() => reserve(randomUUID(), company, limits));
  const { result } = await asService(() => reserve(randomUUID(), company, limits));
  assert.equal(result, 'concurrency_company');
});

check('利用者の月間上限を超える予約は拒否され、記録されない', async () => {
  const user = randomUUID();
  const limits = { maxUserOpen: 5, monthlyUser: SECONDS * 2 };
  assert.equal((await asService(() => reserve(user, company, limits))).result, 'ok');
  assert.equal((await asService(() => reserve(user, company, limits))).result, 'ok');
  assert.equal((await asService(() => reserve(user, company, limits))).result, 'quota_user');
  assert.equal(await monthlyUsed(user), SECONDS * 2);
  assert.equal(await rowCount(user), 2);
});

check('企業の月間上限を超える予約は拒否される', async () => {
  const limits = { maxUserOpen: 5, maxCompanyOpen: 5, monthlyCompany: SECONDS };
  assert.equal((await asService(() => reserve(randomUUID(), company, limits))).result, 'ok');
  assert.equal((await asService(() => reserve(randomUUID(), company, limits))).result, 'quota_company');
});

check('前月の利用は今月の上限に数えない', async () => {
  const user = randomUUID();
  await addMember(company, user);
  await asSuper(() => db.query(
    "insert into public.gpt_live_sessions (reservation_id, request_id, company_id, user_id, strategy_id, reserved_seconds, expires_at, created_at) values ($1, $2, $3, $4, $5, 3600, now(), date_trunc('month', now()) - interval '1 day')",
    [randomUUID(), randomUUID(), company, user, S1],
  ));
  assert.equal((await asService(() => reserve(user, company, { monthlyUser: 3600 }))).result, 'ok');
});

check('同じ要求の再送は二重に計上されず、行も増えない', async () => {
  const user = randomUUID();
  const requestId = randomUUID();
  const first = await asService(() => reserve(user, company, {}, requestId));
  assert.equal(first.result, 'ok');
  const retry = await asService(() => reserve(user, company, { maxUserOpen: 5 }, requestId));
  assert.equal(retry.result, 'duplicate');
  assert.equal(await monthlyUsed(user), SECONDS);
  assert.equal(await rowCount(user), 1);
});

check('要求IDは利用者ごとに区切られ、別の利用者の同じIDは受理される', async () => {
  const requestId = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  assert.equal((await asService(() => reserve(userA, company, { maxUserOpen: 5 }, requestId))).result, 'ok');
  assert.equal((await asService(() => reserve(userB, company, { maxUserOpen: 5 }, requestId))).result, 'ok');
});

check('所属していない企業では予約できず、利用も計上されない（企業間の分離）', async () => {
  const outsider = randomUUID();
  const { result } = await asService(() => reserve(outsider, company, { member: false }));
  assert.equal(result, 'forbidden');
  assert.equal(await monthlyUsed(outsider), 0);
  assert.equal(await rowCount(outsider), 0);
});

check('終了APIは記録のみ。同時接続の枠も月間利用の計上も戻らない（取り戻しの防止）', async () => {
  const user = randomUUID();
  const first = await asService(() => reserve(user, company));
  assert.equal(first.result, 'ok');
  assert.equal(await asService(() => close(first.reservationId, user)), company);
  assert.equal((await asService(() => reserve(user, company))).result, 'concurrency_user');
  assert.equal(await monthlyUsed(user), SECONDS);
});

check('終了の再送は何度呼んでも結果を変えない', async () => {
  const user = randomUUID();
  const { reservationId } = await asService(() => reserve(user, company));
  assert.equal(await asService(() => close(reservationId, user)), company);
  const endedAt = (await asSuper(() => db.query('select ended_at::text as e from public.gpt_live_sessions where reservation_id = $1', [reservationId]))).rows[0].e;
  assert.equal(await asService(() => close(reservationId, user)), company);
  assert.equal((await asSuper(() => db.query('select ended_at::text as e from public.gpt_live_sessions where reservation_id = $1', [reservationId]))).rows[0].e, endedAt);
  assert.equal(await monthlyUsed(user), SECONDS);
});

check('終了APIは、予約した本人以外の予約を終了できない', async () => {
  const owner = randomUUID();
  const other = randomUUID();
  const { reservationId } = await asService(() => reserve(owner, company));
  assert.equal(await asService(() => close(reservationId, other)), null);
  const stored = await asSuper(() => db.query('select ended_at from public.gpt_live_sessions where reservation_id = $1', [reservationId]));
  assert.equal(stored.rows[0].ended_at, null);
});

check('存在しない予約の終了は何も記録しない', async () => {
  assert.equal(await asService(() => close(randomUUID(), randomUUID())), null);
});

check('期限切れの予約は同時接続の枠を空ける', async () => {
  const user = randomUUID();
  const first = await asService(() => reserve(user, company));
  await asSuper(() => db.query(
    "update public.gpt_live_sessions set expires_at = now() - interval '1 minute' where reservation_id = $1",
    [first.reservationId],
  ));
  assert.equal((await asService(() => reserve(user, company))).result, 'ok');
});

check('anon と authenticated は、表も関数も使えない', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`reset role; set role ${role};`);
    try {
      await assert.rejects(db.query('select count(*) from public.gpt_live_sessions'), /permission denied/, `${role}: 表`);
      await assert.rejects(
        db.query('select public.gpt_live_reserve($1, $2, $3, $4, $5, 1800, 1, 5, 3600, 36000)', [randomUUID(), randomUUID(), company, randomUUID(), S1]),
        /permission denied/,
        `${role}: 予約関数`,
      );
      await assert.rejects(db.query('select public.gpt_live_close($1, $2)', [randomUUID(), randomUUID()]), /permission denied/, `${role}: 終了関数`);
    } finally {
      await db.exec('reset role; set role service_role;');
    }
  }
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    company = await newCompany();
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n  ${error.message}`);
  }
}
await db.close();
console.log(`\n${checks.length - failed}/${checks.length} passed`);
if (failed > 0) process.exit(1);
