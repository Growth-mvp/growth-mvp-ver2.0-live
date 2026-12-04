/* 組織変革ルームの匿名性を、隔離DB（PGlite）で検証する。本番DB・本番の接続設定には触れない。
 * 土台：eval/db/standin.sql ＋ 現行スキーマ（supabase/schema_remote_20260708.sql）から写した組織変革の表・関数・行単位の権限。
 * 段階：1) 現行（main） 2) 改善ブランチの migration を適用（既存行は未移行） 3) 既存行の backfill を適用。
 * 実行：ORG_ANON_MIGRATION=<migration.sql> ORG_ANON_BACKFILL=<backfill.sql> node eval/db/org-anonymity-verify.mjs
 * 出力：標準出力と eval/db/results-org-anonymity/summary.md（生成物） */
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import * as esbuild from 'esbuild';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const schema = fs.readFileSync(path.join(ROOT, 'supabase/schema_remote_20260708.sql'), 'utf8');
const standin = fs.readFileSync(path.join(ROOT, 'eval/db/standin.sql'), 'utf8');
const MIGRATION = process.env.ORG_ANON_MIGRATION ? fs.readFileSync(process.env.ORG_ANON_MIGRATION, 'utf8') : null;
const BACKFILL = process.env.ORG_ANON_BACKFILL ? fs.readFileSync(process.env.ORG_ANON_BACKFILL, 'utf8') : null;
const ROLLBACK = process.env.ORG_ANON_ROLLBACK ? fs.readFileSync(process.env.ORG_ANON_ROLLBACK, 'utf8') : null;

function grab(re, label) {
  const m = schema.match(re);
  if (!m) throw new Error(`現行スキーマに見つからない: ${label}`);
  return m[0];
}
function grabAll(re) {
  return [...schema.matchAll(re)].map((m) => m[0]);
}

const ORG_TABLE_CASES = grab(/CREATE TABLE IF NOT EXISTS "public"\."org_alignment_cases" \([\s\S]*?\n\);/, 'cases table');
const ORG_TABLE_REQUESTS = grab(/CREATE TABLE IF NOT EXISTS "public"\."org_alignment_requests" \([\s\S]*?\n\);/, 'requests table');
const FN_ADMIN = grab(/CREATE OR REPLACE FUNCTION "public"\."fn_is_company_admin"[\s\S]*?\$\$;/, 'fn_is_company_admin');
const FN_MEMBER = grab(/CREATE OR REPLACE FUNCTION "public"\."is_company_member"[\s\S]*?\$\$;/, 'is_company_member');
const POLICIES = grabAll(/CREATE POLICY "[^"]+" ON "public"\."org_alignment_(?:cases|requests)"[\s\S]*?;\n/g);
const RLS = grabAll(/ALTER TABLE "public"\."org_alignment_(?:cases|requests)" ENABLE ROW LEVEL SECURITY;/g);
const CONSTRAINTS = grabAll(/ALTER TABLE ONLY "public"\."org_alignment_(?:cases|requests)"\n\s+ADD CONSTRAINT[^;]+;/g);

const IDS = {
  companyA: '00000000-0000-4000-8000-00000000000a',
  companyB: '00000000-0000-4000-8000-00000000000b',
  admin: '00000000-0000-4000-8000-0000000000a1',
  poster: '00000000-0000-4000-8000-0000000000p1',
  other: '00000000-0000-4000-8000-0000000000o1',
  adminB: '00000000-0000-4000-8000-0000000000b1',
};
// 16進の形に合うように置き換え（上の値は読みやすさのため）
const UID = {
  companyA: '00000000-0000-4000-8000-00000000000a',
  companyB: '00000000-0000-4000-8000-00000000000b',
  admin: '00000000-0000-4000-8000-00000000a001',
  poster: '00000000-0000-4000-8000-00000000b001',
  other: '00000000-0000-4000-8000-00000000c001',
  adminB: '00000000-0000-4000-8000-00000000d001',
};

const db = new PGlite();
const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass, detail });

async function exec(sql) {
  return db.exec(sql);
}
async function asUser(uid, fn) {
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE authenticated');
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    return fn(tx);
  });
}
async function asServiceRole(fn) {
  return db.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE postgres");
    return fn(tx);
  });
}
/* 失敗は結果として返す（RLS・トリガーの拒否の確認に使う） */
async function tryAs(uid, fn) {
  try {
    return { ok: true, value: await asUser(uid, fn) };
  } catch (e) {
    return { ok: false, code: e.code ?? '', message: String(e.message ?? e).split('\n')[0] };
  }
}

async function setup() {
  await exec(standin);
  await exec('alter table companies add column if not exists created_by uuid;');
  await exec('create schema if not exists auth;');
  await exec('create table if not exists auth.users (id uuid primary key);');
  await exec('create table if not exists profiles (id uuid primary key, full_name text, email text);');
  await exec(ORG_TABLE_CASES);
  await exec(ORG_TABLE_REQUESTS);
  await exec(FN_ADMIN);
  await exec(FN_MEMBER);
  for (const stmt of CONSTRAINTS) await exec(stmt);
  for (const stmt of RLS) await exec(stmt);
  for (const stmt of POLICIES) await exec(stmt);
  await exec(`grant select, insert, update, delete on public.org_alignment_cases, public.org_alignment_requests to authenticated;`);
  await exec("do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;");
  await exec(`grant delete on public.org_alignment_cases to anon;`);
  await exec(`insert into companies (id, name, created_by) values ('${UID.companyA}', 'A社（架空）', '${UID.admin}'), ('${UID.companyB}', 'B社（架空）', '${UID.adminB}');`);
  await exec(`insert into company_members (company_id, user_id, role) values
    ('${UID.companyA}', '${UID.admin}', 'admin'),
    ('${UID.companyA}', '${UID.poster}', 'member'),
    ('${UID.companyA}', '${UID.other}', 'member'),
    ('${UID.companyB}', '${UID.adminB}', 'admin');`);
  await exec(`insert into auth.users (id) values ('${UID.admin}'), ('${UID.poster}'), ('${UID.other}'), ('${UID.adminB}');`);
  await exec(`insert into profiles (id, full_name, email) values
    ('${UID.admin}', '管理者A（架空）', 'admin@example.test'),
    ('${UID.poster}', '投稿者P（架空）', 'poster@example.test'),
    ('${UID.other}', '社員O（架空）', 'other@example.test');`);
}

const CASE_FIELDS = `situation_text, counterparty_type, counterparty_detail`;
function newCaseSql(id, visibility, createdBy) {
  return `insert into org_alignment_cases (id, company_id, created_by, visibility_mode, status, situation_text, counterparty_type, counterparty_detail)
    values ('${id}', '${UID.companyA}', ${createdBy ? `'${createdBy}'` : 'null'}, '${visibility}', 'generated', '架空の状況', 'manager', '架空');`;
}

const LEGACY_ANON_CASE = '10000000-0000-4000-8000-000000000001';
const LEGACY_ANON_REQUEST = '10000000-0000-4000-8000-0000000000a1';
const MANAGER_CASE = '10000000-0000-4000-8000-000000000002';
const NEW_ANON_CASE = '10000000-0000-4000-8000-000000000003';
const NEW_ANON_REQUEST = '10000000-0000-4000-8000-0000000000a3';

async function scenarioMain() {
  // 既存の行（改善前の形）：投稿者本人が匿名で投稿し、同じ本人が依頼した
  await asUser(UID.poster, (tx) => tx.exec(newCaseSql(LEGACY_ANON_CASE, 'anonymous', UID.poster)));
  await asUser(UID.poster, (tx) => tx.exec(newCaseSql(MANAGER_CASE, 'manager_only', UID.poster)));
  await asUser(UID.poster, (tx) =>
    tx.exec(`insert into org_alignment_requests (id, company_id, case_id, requested_by) values ('${LEGACY_ANON_REQUEST}', '${UID.companyA}', '${LEGACY_ANON_CASE}', '${UID.poster}');`),
  );
  const adminCreatedBy = await asUser(UID.admin, (tx) =>
    tx.query(`select created_by from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`),
  );
  const v = adminCreatedBy.rows[0]?.created_by ?? null;
  check('現行：管理者は匿名投稿の created_by を直接読める（既存の行）', v === UID.poster, `読めた値=${v ?? 'null'}`);
  const reqBy = await asUser(UID.admin, (tx) =>
    tx.query(`select requested_by from org_alignment_requests where id = '${LEGACY_ANON_REQUEST}'`),
  );
  check('現行：管理者は依頼の requested_by を直接読める', reqBy.rows[0]?.requested_by === UID.poster, `読めた値=${reqBy.rows[0]?.requested_by ?? 'null'}`);
  const other = await asUser(UID.other, (tx) => tx.query(`select id from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('現行：他の社員は匿名投稿が見えない', other.rows.length === 0, `行数=${other.rows.length}`);
  const adminB = await asUser(UID.adminB, (tx) => tx.query(`select id from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('現行：別会社の管理者には見えない', adminB.rows.length === 0, `行数=${adminB.rows.length}`);
  const poster = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('現行：投稿者本人は自分の匿名投稿を読める', poster.rows.length === 1, `行数=${poster.rows.length}`);
}

async function scenarioAfterMigration() {
  const delAfter = await asServiceRole((tx) => tx.query(`select has_table_privilege('anon', 'public.org_alignment_cases', 'DELETE') as a, has_table_privilege('authenticated', 'public.org_alignment_cases', 'DELETE') as u`));
  check('移行後：表の DELETE は anon・authenticated とも外れている', delAfter.rows[0]?.a === false && delAfter.rows[0]?.u === false, `anon=${delAfter.rows[0]?.a} authenticated=${delAfter.rows[0]?.u}`);
  // 既存の行は migration では書き換えない（backfill で別途移行する）
  const legacy = await asUser(UID.admin, (tx) => tx.query(`select created_by from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('migration後（backfill前）：既存の匿名行は created_by が残る（移行対象）', legacy.rows[0]?.created_by === UID.poster, `値=${legacy.rows[0]?.created_by ?? 'null'}`);

  // 新規の匿名投稿：作成者は空、保護領域に本人
  const created = await tryAs(UID.poster, (tx) => tx.exec(newCaseSql(NEW_ANON_CASE, 'anonymous', UID.poster)));
  check('migration後：新規の匿名投稿は作成できる', created.ok, created.ok ? '' : `${created.code} ${created.message}`);
  const newRow = await asServiceRole((tx) => tx.query(`select created_by, visibility_mode from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：新規の匿名投稿は cases.created_by が空', newRow.rows[0]?.created_by === null, `値=${newRow.rows[0]?.created_by ?? 'null'}`);
  const owner = await asServiceRole((tx) => tx.query(`select user_id from org_alignment_case_owners where case_id = '${NEW_ANON_CASE}'`));
  check('migration後：新規の匿名投稿の所有者は保護領域に記録される', owner.rows[0]?.user_id === UID.poster, `値=${owner.rows[0]?.user_id ?? 'なし'}`);

  const adminNew = await asUser(UID.admin, (tx) => tx.query(`select created_by from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：管理者は新規の匿名投稿の作成者を読めない', adminNew.rows.length === 1 && adminNew.rows[0].created_by === null, `行数=${adminNew.rows.length}`);
  const adminOwner = await asUser(UID.admin, (tx) => tx.query(`select * from org_alignment_case_owners`));
  check('migration後：管理者は保護領域の所有者を読めない', adminOwner.rows.length === 0, `行数=${adminOwner.rows.length}`);

  const posterHist = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：投稿者本人は自分の匿名投稿の履歴を読める', posterHist.rows.length === 1, `行数=${posterHist.rows.length}`);
  const otherNew = await asUser(UID.other, (tx) => tx.query(`select id from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：他の社員は新規の匿名投稿が見えない', otherNew.rows.length === 0, `行数=${otherNew.rows.length}`);

  // 新規の匿名依頼：依頼者は保護領域へ、requested_by は空
  const reqIns = await tryAs(UID.poster, (tx) =>
    tx.exec(`insert into org_alignment_requests (id, company_id, case_id, requested_by) values ('${NEW_ANON_REQUEST}', '${UID.companyA}', '${NEW_ANON_CASE}', '${UID.poster}');`),
  );
  check('migration後：匿名投稿への本人の依頼は作成できる', reqIns.ok, reqIns.ok ? '' : `${reqIns.code} ${reqIns.message}`);
  const reqRow = await asServiceRole((tx) => tx.query(`select requested_by from org_alignment_requests where id = '${NEW_ANON_REQUEST}'`));
  check('migration後：新規の匿名依頼は requested_by が空', reqRow.rows[0]?.requested_by === null, `値=${reqRow.rows[0]?.requested_by ?? 'null'}`);
  const adminReq = await asUser(UID.admin, (tx) => tx.query(`select requested_by from org_alignment_requests where id = '${NEW_ANON_REQUEST}'`));
  check('migration後：管理者は新規の匿名依頼の依頼者を読めない', adminReq.rows.length === 1 && adminReq.rows[0].requested_by === null, `行数=${adminReq.rows.length}`);
  const posterReq = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_requests where id = '${NEW_ANON_REQUEST}'`));
  check('migration後：投稿者本人は自分の匿名依頼の履歴を読める', posterReq.rows.length === 1, `行数=${posterReq.rows.length}`);

  // 公開範囲の変更：匿名の解除は本人のみ。管理者は解除できない
  const adminUnanon = await tryAs(UID.admin, (tx) =>
    tx.exec(`update org_alignment_cases set visibility_mode = 'named' where id = '${NEW_ANON_CASE}';`),
  );
  const stillAnon = await asServiceRole((tx) => tx.query(`select visibility_mode, created_by from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：管理者は匿名投稿を解除できない', !adminUnanon.ok && stillAnon.rows[0]?.visibility_mode === 'anonymous', adminUnanon.ok ? '解除された' : `拒否 ${adminUnanon.code}`);
  const posterUnanon = await tryAs(UID.poster, (tx) =>
    tx.exec(`update org_alignment_cases set visibility_mode = 'named' where id = '${NEW_ANON_CASE}';`),
  );
  const afterUnanon = await asServiceRole((tx) => tx.query(`select created_by from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('migration後：投稿者本人は匿名を解除でき、作成者が戻る', posterUnanon.ok && afterUnanon.rows[0]?.created_by === UID.poster, posterUnanon.ok ? '' : `${posterUnanon.code} ${posterUnanon.message}`);
  // 再び匿名に戻す
  await tryAs(UID.poster, (tx) => tx.exec(`update org_alignment_cases set visibility_mode = 'anonymous' where id = '${NEW_ANON_CASE}';`));
}

/* 依頼者を移さない（手順2を外した）不完全な移行は、依頼の確認（手順5）で止まり、何も変えない */
function backfillWithoutRequesterMove(sql) {
  const from = sql.indexOf('-- 2) ');
  const to = sql.indexOf('-- 3) ');
  if (from < 0 || to < from) throw new Error('backfill の構造が想定と違う（手順2・3の位置）');
  return sql.slice(0, from) + sql.slice(to);
}
async function scenarioBackfillGuard() {
  let error = null;
  try {
    await exec(backfillWithoutRequesterMove(BACKFILL));
  } catch (e) {
    error = String(e.message ?? e).split('\n')[0];
  }
  try {
    await exec('ROLLBACK;');
  } catch {}
  check('backfill：依頼者を移さない移行は、依頼の確認（保護領域の所有者を参照）で止まる', error !== null && error.includes('anonymous requests still carry the author'), error ? `例外=${error}` : '例外なし（不完全な移行が通った）');
  const legacyReq = await asServiceRole((tx) => tx.query(`select requested_by from org_alignment_requests where id = '${LEGACY_ANON_REQUEST}'`));
  check('backfill：止まった移行は何も変えない（既存の依頼者は作成者列に残る）', legacyReq.rows[0]?.requested_by === UID.poster, `値=${legacyReq.rows[0]?.requested_by ?? 'null'}`);
}

async function scenarioAfterBackfill() {
  const legacy = await asServiceRole((tx) => tx.query(`select created_by from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('backfill後：既存の匿名行の created_by が空になる', legacy.rows[0]?.created_by === null, `値=${legacy.rows[0]?.created_by ?? 'null'}`);
  const legacyOwner = await asServiceRole((tx) => tx.query(`select user_id from org_alignment_case_owners where case_id = '${LEGACY_ANON_CASE}'`));
  check('backfill後：既存の匿名行の所有者が保護領域に移る', legacyOwner.rows[0]?.user_id === UID.poster, `値=${legacyOwner.rows[0]?.user_id ?? 'なし'}`);
  const adminLegacy = await asUser(UID.admin, (tx) => tx.query(`select created_by from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('backfill後：管理者は既存の匿名行の作成者を読めない', adminLegacy.rows[0]?.created_by === null, `値=${adminLegacy.rows[0]?.created_by ?? 'null'}`);
  const legacyReq = await asServiceRole((tx) => tx.query(`select requested_by from org_alignment_requests where id = '${LEGACY_ANON_REQUEST}'`));
  check('backfill後：既存の匿名依頼の requested_by が空になる', legacyReq.rows[0]?.requested_by === null, `値=${legacyReq.rows[0]?.requested_by ?? 'null'}`);
  const posterLegacy = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  check('backfill後：投稿者本人は既存の匿名投稿を読める', posterLegacy.rows.length === 1, `行数=${posterLegacy.rows.length}`);
  // 管理者にだけ共有（manager_only）は従来どおり、作成者が見える（設計どおり）
  const adminManager = await asUser(UID.admin, (tx) => tx.query(`select created_by from org_alignment_cases where id = '${MANAGER_CASE}'`));
  check('管理者にだけ共有：作成者が管理者に見える（従来どおり・全管理者）', adminManager.rows[0]?.created_by === UID.poster, `値=${adminManager.rows[0]?.created_by ?? 'null'}`);
}

/* 告知時の本人確認（サーバーの告知の検査と同じ問い合わせ）：匿名投稿者の名前を告知に含めないための照合 */
async function announcementGuardCheck(label) {
  const viaCases = await asServiceRole((tx) =>
    tx.query(`select created_by from org_alignment_cases where id = '${NEW_ANON_CASE}' and visibility_mode = 'anonymous'`),
  );
  const viaOwners = await asServiceRole((tx) =>
    tx.query(`select o.user_id from org_alignment_case_owners o where o.case_id = '${NEW_ANON_CASE}'`),
  );
  const fromCases = viaCases.rows[0]?.created_by ?? null;
  const fromOwners = viaOwners.rows[0]?.user_id ?? null;
  check(`${label}：旧い照合（作成者列）では匿名投稿者を見つけられない（照合は保護領域へ移す必要がある）`, fromCases === null, `cases.created_by=${fromCases ?? 'null'}`);
  check(`${label}：告知の照合は、保護領域（所有者）から見つけられる`, fromOwners === UID.poster, `owners=${fromOwners ?? 'なし'}`);
}

/* 本人の履歴と削除の問い合わせ。旧アプリ（作成者列だけで絞る）と新アプリ（保護領域も含める）の両方を、同じDBで確かめる */
const OLD_LIST = (uid) => `select id from org_alignment_cases where created_by = '${uid}'`;
const NEW_LIST = (uid) =>
  `select id from org_alignment_cases where created_by = '${uid}' or id in (select case_id from org_alignment_case_owners where user_id = '${uid}')`;
async function scenarioHistory(label) {
  const oldPoster = await asUser(UID.poster, (tx) => tx.query(OLD_LIST(UID.poster)));
  const newPoster = await asUser(UID.poster, (tx) => tx.query(NEW_LIST(UID.poster)));
  const newAdmin = await asUser(UID.admin, (tx) => tx.query(NEW_LIST(UID.admin)));
  const oldHas = oldPoster.rows.some((r) => r.id === NEW_ANON_CASE);
  const newHas = newPoster.rows.some((r) => r.id === NEW_ANON_CASE);
  check(`${label}：本人の履歴（新アプリの問い合わせ）に、匿名投稿が出る`, newHas, `行に含む=${newHas}`);
  check(`${label}：旧アプリの問い合わせ（作成者列だけ）では、新規の匿名投稿は出ない（移行の途中の窓を記録）`, !oldHas, `旧アプリで見える=${oldHas}`);
  check(`${label}：管理者の新しい問い合わせでは、他人の匿名投稿が出ない`, !newAdmin.rows.some((r) => r.id === NEW_ANON_CASE), `管理者の行数=${newAdmin.rows.length}`);
  // 削除：本人は、保護領域で本人と確かめられた匿名投稿を、RLSのもとで削除できる
  const DEL_CASE = '10000000-0000-4000-8000-000000000009';
  await tryAs(UID.poster, (tx) => tx.exec(newCaseSql(DEL_CASE, 'anonymous', null)));
  // 旧アプリの削除（表への直接の DELETE）は、移行後は権限で拒否される（残留タブでも成功と表示しない）
  const OLD_DEL_CASE = '10000000-0000-4000-8000-00000000000a';
  await tryAs(UID.poster, (tx) => tx.exec(newCaseSql(OLD_DEL_CASE, 'anonymous', null)));
  const oldDel = await tryAs(UID.poster, (tx) => tx.exec(`delete from org_alignment_cases where id = '${OLD_DEL_CASE}' and created_by = '${UID.poster}';`));
  const stillThere = await asServiceRole((tx) => tx.query(`select id from org_alignment_cases where id = '${OLD_DEL_CASE}'`));
  check(`${label}：旧アプリの削除は権限で拒否され、エラーとして返る（残る。成功と表示されない）`, !oldDel.ok && oldDel.code === '42501' && stillThere.rows.length === 1, `旧アプリの削除=${oldDel.ok ? '成功扱い' : oldDel.code} 残り=${stillThere.rows.length}`);
  const del = await tryAs(UID.poster, (tx) => tx.query(`select public.delete_org_alignment_case('${DEL_CASE}') as n`));
  const gone = await asServiceRole((tx) => tx.query(`select id from org_alignment_cases where id = '${DEL_CASE}'`));
  check(`${label}：本人は自分の匿名投稿を削除の関数で消せる（件数1）`, del.ok && del.value.rows[0]?.n === 1 && gone.rows.length === 0, del.ok ? `件数=${del.value.rows[0]?.n}` : `${del.code} ${del.message}`);
  // 持っていない投稿への削除は、関数が0件を返す（アプリは0件を失敗として扱う）
  const other = await tryAs(UID.other, (tx) => tx.query(`select public.delete_org_alignment_case('${NEW_ANON_CASE}') as n`));
  const remaining = await asServiceRole((tx) => tx.query(`select id from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check(`${label}：持っていない匿名投稿は、削除の関数で0件になり残る`, other.ok && other.value.rows[0]?.n === 0 && remaining.rows.length === 1, other.ok ? `件数=${other.value.rows[0]?.n} 残り=${remaining.rows.length}` : `${other.code}`);
}

/* 切り戻し：保護領域の所有者が作成者列へ戻り、元の権限と表に戻ること（切り戻しは、管理者に作成者が再び見える点を含めて判断する） */
async function scenarioRollback(rollbackSql) {
  try {
    await exec(rollbackSql);
  } catch (e) {
    check('切り戻しSQLを適用できる', false, `${e.code} ${String(e.message).split('\n')[0]}`);
    return;
  }
  check('切り戻しSQLを適用できる', true, '');
  const legacy = await asServiceRole((tx) => tx.query(`select created_by from org_alignment_cases where id = '${LEGACY_ANON_CASE}'`));
  const fresh = await asServiceRole((tx) => tx.query(`select created_by from org_alignment_cases where id = '${NEW_ANON_CASE}'`));
  check('切り戻し後：既存の匿名投稿の作成者が戻る', legacy.rows[0]?.created_by === UID.poster, `値=${legacy.rows[0]?.created_by ?? 'null'}`);
  check('切り戻し後：新規の匿名投稿の作成者が戻る（保護領域から）', fresh.rows[0]?.created_by === UID.poster, `値=${fresh.rows[0]?.created_by ?? 'null'}`);
  const gone = await asServiceRole((tx) => tx.query(`select to_regclass('public.org_alignment_case_owners') as t`));
  check('切り戻し後：保護領域の表が外れている', gone.rows[0]?.t === null, `表=${gone.rows[0]?.t ?? 'なし'}`);
  const poster = await asUser(UID.poster, (tx) => tx.query(OLD_LIST(UID.poster)));
  const priv = await asServiceRole((tx) => tx.query(`select has_table_privilege('anon', 'public.org_alignment_cases', 'DELETE') as a, has_table_privilege('authenticated', 'public.org_alignment_cases', 'DELETE') as d, to_regprocedure('public.delete_org_alignment_case(uuid)') as f`));
  check('切り戻し後：表の DELETE が anon・authenticated とも本番の現状（あり）に戻り、削除の関数は外れている', priv.rows[0]?.a === true && priv.rows[0]?.d === true && priv.rows[0]?.f === null, `anon=${priv.rows[0]?.a} authenticated=${priv.rows[0]?.d} 関数=${priv.rows[0]?.f ?? 'なし'}`);
  check('切り戻し後：本人は自分の投稿を、旧アプリの問い合わせで読める', poster.rows.some((r) => r.id === NEW_ANON_CASE) && poster.rows.some((r) => r.id === LEGACY_ANON_CASE), `行数=${poster.rows.length}`);
}

/* 告知の照合の実装（utils/supabase/org-alignment-poster-identity.ts）を、同じ隔離DBに対して動かす */
async function loadHelper() {
  const outDir = path.join(ROOT, 'eval/db/results-org-anonymity');
  fs.mkdirSync(outDir, { recursive: true });
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'utils/supabase/org-alignment-poster-identity.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const file = path.join(outDir, 'poster-identity.mjs');
  fs.writeFileSync(file, built.outputFiles[0].text);
  return (await import(pathToFileURL(file).href)).restrictedPosterIds;
}
/* 告知の照合が使う admin クライアント（from().select(列).in(列, 値)）を、隔離DBの問い合わせに置き換える。管理用（RLSを通さない）の経路 */
function adminAdapter() {
  return {
    from: (table) => ({
      select: (cols) => ({
        in: async (col, values) => {
          try {
            const r = await db.query(`select ${cols} from ${table} where ${col} = any($1::uuid[])`, [values]);
            return { data: r.rows, error: null };
          } catch (e) {
            return { data: null, error: { message: String(e.message).split('\n')[0], code: e.code ?? '' } };
          }
        },
      }),
    }),
  };
}
async function sourceRowsFor(caseIds) {
  const r = await db.query(`select id, created_by, visibility_mode from org_alignment_cases where id = any($1::uuid[])`, [caseIds]);
  return r.rows.map((row) => ({ case_id: row.id, org_alignment_cases: { created_by: row.created_by, visibility_mode: row.visibility_mode } }));
}
async function helperCheck(label, restrictedPosterIds, caseIds, expectation) {
  let ids = null;
  let thrown = '';
  try {
    ids = await restrictedPosterIds(adminAdapter(), await sourceRowsFor(caseIds));
  } catch (e) {
    thrown = String(e.message);
  }
  if (expectation === 'throws') {
    check(`${label}：照合は例外になり、告知を通さない（閉じた側）`, ids === null && thrown !== '', thrown ? `例外=${thrown.slice(0, 40)}` : `返り値=${JSON.stringify(ids)}`);
  } else {
    check(`${label}：照合は投稿者を取れる`, ids !== null && ids.includes(UID.poster), `返り値=${JSON.stringify(ids)}${thrown ? ` 例外=${thrown}` : ''}`);
  }
}

/* 移行前（保護領域の表が無い）の新アプリ：表が無いことを 42P01 で受け、作成者列で一覧・削除・告知の照合が動く */
async function scenarioPreMigrationNewApp(restrictedPosterIds) {
  const PRE_ANON = '10000000-0000-4000-8000-00000000000c';
  let ownersErr = null;
  try {
    await asUser(UID.poster, (tx) => tx.query(`select case_id from org_alignment_case_owners`));
  } catch (e) {
    ownersErr = e;
  }
  check('移行前：保護領域の表を読むと「表が無い」（42P01）になる（新アプリはこれを受けて作成者列で動く）', ownersErr?.code === '42P01', `code=${ownersErr?.code ?? 'なし'}`);
  const list = await asUser(UID.poster, (tx) => tx.query(OLD_LIST(UID.poster)));
  check('移行前：本人の一覧（作成者列で絞る）に、既存の匿名投稿が出る', list.rows.some((r) => r.id === LEGACY_ANON_CASE), `行数=${list.rows.length}`);
  await tryAs(UID.poster, (tx) => tx.exec(newCaseSql(PRE_ANON, 'anonymous', UID.poster)));
  const rpcBefore = await tryAs(UID.poster, (tx) => tx.query(`select public.delete_org_alignment_case('${PRE_ANON}') as n`));
  check('移行前：削除の関数はまだ無い（42883。新アプリは従来の直接削除へ戻る）', !rpcBefore.ok && rpcBefore.code === '42883', `code=${rpcBefore.code ?? 'なし'}`);
  const del = await tryAs(UID.poster, (tx) => tx.exec(`delete from org_alignment_cases where id = '${PRE_ANON}' and created_by = '${UID.poster}';`));
  const gone = await asServiceRole((tx) => tx.query(`select id from org_alignment_cases where id = '${PRE_ANON}'`));
  check('移行前：本人の削除（作成者列で絞る）は、実際に消える', del.ok && gone.rows.length === 0, del.ok ? `残り=${gone.rows.length}` : `${del.code} ${del.message}`);
  await helperCheck('移行前（新アプリの告知の照合）', restrictedPosterIds, [LEGACY_ANON_CASE], 'found');
}

/* 個別依頼の返答・追加確認・既読・担当（20261204000000 の関数とRLS）。関数はサービスロールだけが呼ぶ */
const REQ_HANDLING_MIGRATION = process.env.ORG_REQ_HANDLING_MIGRATION ? fs.readFileSync(process.env.ORG_REQ_HANDLING_MIGRATION, 'utf8') : null;
const REQ_HANDLING_ROLLBACK = process.env.ORG_REQ_HANDLING_ROLLBACK ? fs.readFileSync(process.env.ORG_REQ_HANDLING_ROLLBACK, 'utf8') : null;
const REQ_NAMED = '10000000-0000-4000-8000-0000000000a4';

async function asServiceRoleFn(fn) {
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    return fn(tx);
  });
}
async function tryServiceFn(sql) {
  try {
    const r = await asServiceRoleFn((tx) => tx.query(sql));
    return { ok: true, rows: r.rows };
  } catch (e) {
    return { ok: false, code: e.code ?? '', message: String(e.message ?? e).split('\n')[0] };
  }
}
async function tryExec(sql) {
  try {
    await exec(sql);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: e.code ?? '', message: String(e.message ?? e).split('\n')[0] };
  }
}
const sqlQuote = (s) => `'${s.replace(/'/g, "''")}'`;

async function scenarioRequestHandling() {
  if (!REQ_HANDLING_MIGRATION) return;
  await exec("do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;");
  const applied = await tryExec(REQ_HANDLING_MIGRATION);
  check('依頼の対応：migration（返答・追加確認・既読・担当）が適用できる', applied.ok, applied.ok ? '' : applied.message);
  if (!applied.ok) return;

  if (REQ_HANDLING_ROLLBACK) {
    const unusedRollback = await tryExec(REQ_HANDLING_ROLLBACK);
    check('利用開始前：第1段階に保存データがない間は切り戻せる', unusedRollback.ok, unusedRollback.ok ? '' : unusedRollback.message);
    if (!unusedRollback.ok) await exec('ROLLBACK;');
    if (unusedRollback.ok) await exec(REQ_HANDLING_MIGRATION);
  }

  await exec(`insert into org_alignment_requests (id, company_id, case_id, requested_by) values ('${REQ_NAMED}', '${UID.companyA}', '${MANAGER_CASE}', '${UID.poster}');`);

  const direct = await tryAs(UID.poster, (tx) => tx.query(`select public.org_alignment_request_reply('${UID.poster}', '${NEW_ANON_REQUEST}', 'x', false) as r`));
  check('依頼の対応：一般の利用者は返答の関数を直接呼べない', !direct.ok && direct.code === '42501', direct.ok ? '実行できた' : `拒否 ${direct.code}`);

  const reply1 = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.admin)}, ${sqlQuote(NEW_ANON_REQUEST)}, ${sqlQuote('確認しました。来週すり合わせます。')}, false) as r`);
  check('依頼の対応：管理者の返答で状態が対応中になる（未対応→対応中）', reply1.ok && reply1.rows[0].r?.status === 'reviewing', reply1.ok ? `状態=${reply1.rows[0].r?.status}` : reply1.message);
  const msgCount = await asServiceRole((tx) => tx.query(`select count(*)::int as n from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}' and sender_role = 'admin'`));
  check('依頼の対応：返答は1件だけ保存される', msgCount.rows[0].n === 1, `件数=${msgCount.rows[0].n}`);

  const replyByMember = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.other)}, ${sqlQuote(NEW_ANON_REQUEST)}, 'x', false) as r`);
  check('依頼の対応：同じ会社の一般社員は返答できない', !replyByMember.ok && replyByMember.code === '42501', replyByMember.message);
  const replyByOtherCompany = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.adminB)}, ${sqlQuote(NEW_ANON_REQUEST)}, 'x', false) as r`);
  check('依頼の対応：別会社の管理者は返答できない', !replyByOtherCompany.ok && replyByOtherCompany.code === '42501', replyByOtherCompany.message);
  const emptyReply = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.admin)}, ${sqlQuote(NEW_ANON_REQUEST)}, '   ', false) as r`);
  check('依頼の対応：空の返答は保存されない', !emptyReply.ok && emptyReply.code === '22023', emptyReply.message);

  const post = await tryServiceFn(`select public.org_alignment_request_post_message(${sqlQuote(UID.poster)}, ${sqlQuote(NEW_ANON_REQUEST)}, ${sqlQuote('ありがとうございます。補足します。')}) as r`);
  check('依頼の対応：匿名の依頼者は追加確認を返信できる', post.ok, post.ok ? '' : post.message);
  const postByOther = await tryServiceFn(`select public.org_alignment_request_post_message(${sqlQuote(UID.other)}, ${sqlQuote(NEW_ANON_REQUEST)}, 'x') as r`);
  check('依頼の対応：依頼者でない社員は追加確認を返信できない', !postByOther.ok && postByOther.code === '42501', postByOther.message);

  const posterView = await asUser(UID.poster, (tx) => tx.query(`select sender_role from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}' order by created_at`));
  check('依頼の対応：投稿者本人は自分の依頼の返答と追加確認を読める', posterView.rows.length >= 2, `行数=${posterView.rows.length}`);
  const otherView = await asUser(UID.other, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}'`));
  check('依頼の対応：同じ会社の一般社員は他人の依頼の返答を読めない', otherView.rows.length === 0, `行数=${otherView.rows.length}`);
  const adminBView = await asUser(UID.adminB, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}'`));
  check('依頼の対応：別会社の管理者は返答を読めない', adminBView.rows.length === 0, `行数=${adminBView.rows.length}`);
  const adminView = await asUser(UID.admin, (tx) => tx.query(`select sender_role from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}'`));
  check('依頼の対応：管理者は依頼者の追加確認を読める', adminView.rows.some((r) => r.sender_role === 'requester'), `行数=${adminView.rows.length}`);

  const cols = await asServiceRole((tx) => tx.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'org_alignment_request_messages'`));
  const identityCols = cols.rows.map((r) => r.column_name).filter((c) => /user|by|email|name/i.test(c));
  check('依頼の対応：返答の表に、依頼者・投稿者の識別子の列が無い', identityCols.length === 0, `列=${cols.rows.map((r) => r.column_name).join(',')}`);

  const readBy = await tryServiceFn(`select public.org_alignment_request_mark_read(${sqlQuote(UID.other)}, ${sqlQuote(NEW_ANON_REQUEST)}) as r`);
  check('依頼の対応：依頼者でない社員は既読にできない', !readBy.ok && readBy.code === '42501', readBy.message);
  const read1 = await tryServiceFn(`select public.org_alignment_request_mark_read(${sqlQuote(UID.poster)}, ${sqlQuote(NEW_ANON_REQUEST)}) as r`);
  check('依頼の対応：依頼者が読むと既読になり、返答は未読でなくなる', read1.ok, read1.ok ? '' : read1.message);
  const unread1 = await asServiceRole((tx) => tx.query(`select (select max(created_at) from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}' and sender_role = 'admin') > (select requester_read_at from org_alignment_requests where id = '${NEW_ANON_REQUEST}') as unread`));
  check('依頼の対応：既読のあとの返答がなければ未読でない', unread1.rows[0].unread === false, `未読=${unread1.rows[0].unread}`);

  const complete = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.admin)}, ${sqlQuote(NEW_ANON_REQUEST)}, ${sqlQuote('対応を完了しました。')}, true) as r`);
  check('依頼の対応：返答して完了すると、状態は完了になる', complete.ok && complete.rows[0].r?.status === 'resolved', complete.ok ? `状態=${complete.rows[0].r?.status}` : complete.message);
  const postAfterCompletion = await tryServiceFn(`select public.org_alignment_request_post_message(${sqlQuote(UID.poster)}, ${sqlQuote(NEW_ANON_REQUEST)}, ${sqlQuote('完了後の追加確認')}) as r`);
  const messagesAfterCompletion = await db.query('select count(*)::int as n from org_alignment_request_messages where request_id = $1 and body = $2', [NEW_ANON_REQUEST, '完了後の追加確認']);
  check('依頼の対応：完了後は本人でも追加確認を保存できない',
    !postAfterCompletion.ok && postAfterCompletion.message === 'request_resolved' && messagesAfterCompletion.rows[0].n === 0,
    postAfterCompletion.ok ? '追加確認が保存された' : postAfterCompletion.message);
  const unread2 = await asServiceRole((tx) => tx.query(`select (select max(created_at) from org_alignment_request_messages where request_id = '${NEW_ANON_REQUEST}' and sender_role = 'admin') > (select requester_read_at from org_alignment_requests where id = '${NEW_ANON_REQUEST}') as unread`));
  check('依頼の対応：既読のあとに新しい返答があれば未読になる', unread2.rows[0].unread === true, `未読=${unread2.rows[0].unread}`);

  const assignSelf = await tryServiceFn(`select public.org_alignment_request_assign(${sqlQuote(UID.admin)}, ${sqlQuote(REQ_NAMED)}, ${sqlQuote(UID.admin)}) as r`);
  check('依頼の対応：管理者は依頼を引き受け、担当に記録される', assignSelf.ok, assignSelf.ok ? '' : assignSelf.message);
  const assignMember = await tryServiceFn(`select public.org_alignment_request_assign(${sqlQuote(UID.admin)}, ${sqlQuote(REQ_NAMED)}, ${sqlQuote(UID.other)}) as r`);
  check('依頼の対応：一般社員は担当に指定できない', !assignMember.ok && assignMember.code === '22023', assignMember.message);
  const assignByPoster = await tryServiceFn(`select public.org_alignment_request_assign(${sqlQuote(UID.poster)}, ${sqlQuote(REQ_NAMED)}, ${sqlQuote(UID.admin)}) as r`);
  check('依頼の対応：依頼者は担当を変えられない', !assignByPoster.ok && assignByPoster.code === '42501', assignByPoster.message);

  const namedReply = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.admin)}, ${sqlQuote(REQ_NAMED)}, ${sqlQuote('ご相談ありがとうございます。')}, false) as r`);
  check('依頼の対応：氏名付きの依頼にも返答できる', namedReply.ok && namedReply.rows[0].r?.status === 'reviewing', namedReply.ok ? '' : namedReply.message);

  const dupNamed = await tryExec(`insert into org_alignment_requests (company_id, case_id, requested_by) values ('${UID.companyA}', '${MANAGER_CASE}', '${UID.poster}');`);
  check('依頼の対応：同じ依頼の二重登録は、一意制約で1件に保たれる', !dupNamed.ok && dupNamed.code === '23505', dupNamed.message);
  const dupAnon = await tryExec(`insert into org_alignment_requests (company_id, case_id, requested_by) values ('${UID.companyA}', '${NEW_ANON_CASE}', '${UID.poster}');`);
  check('依頼の対応：匿名の依頼の二重登録も、保護領域の一意制約で1件に保たれる', !dupAnon.ok && dupAnon.code === '23505', dupAnon.message);

  const OTHER_ANON_CASE = '10000000-0000-4000-8000-0000000000a5';
  const OTHER_ANON_REQUEST = '10000000-0000-4000-8000-0000000000a6';
  const otherCase = await tryAs(UID.other, (tx) => tx.exec(newCaseSql(OTHER_ANON_CASE, 'anonymous', null)));
  check('依頼の対応：別の社員も、自分の匿名投稿を作れる', otherCase.ok, otherCase.ok ? '' : otherCase.message);
  await exec(`insert into org_alignment_requests (id, company_id, case_id, requested_by) values ('${OTHER_ANON_REQUEST}', '${UID.companyA}', '${OTHER_ANON_CASE}', '${UID.other}');`);
  const otherReply = await tryServiceFn(`select public.org_alignment_request_reply(${sqlQuote(UID.admin)}, ${sqlQuote(OTHER_ANON_REQUEST)}, ${sqlQuote('社員Oさんへの返答です。')}, false) as r`);
  check('依頼の対応：別の社員の匿名依頼に管理者が返答できる', otherReply.ok, otherReply.ok ? '' : otherReply.message);
  const posterSeesOther = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${OTHER_ANON_REQUEST}'`));
  check('依頼の対応：異なる匿名依頼の社員同士で、他人の返答は見えない（投稿者Pは自分の匿名依頼を持っていても）', posterSeesOther.rows.length === 0, `行数=${posterSeesOther.rows.length}`);
  const otherSeesOwn = await asUser(UID.other, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${OTHER_ANON_REQUEST}'`));
  check('依頼の対応：匿名依頼の本人は、自分の依頼の返答を読める', otherSeesOwn.rows.length >= 1, `行数=${otherSeesOwn.rows.length}`);
  const adminBSeesOther = await asUser(UID.adminB, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${OTHER_ANON_REQUEST}'`));
  check('依頼の対応：別会社の管理者は、この会社の匿名依頼の返答を読めない', adminBSeesOther.rows.length === 0, `行数=${adminBSeesOther.rows.length}`);
  const posterSeesNamed = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_request_messages where request_id = '${REQ_NAMED}'`));
  check('依頼の対応：投稿者Pは、自分の氏名付き依頼の返答を読める', posterSeesNamed.rows.length >= 1, `行数=${posterSeesNamed.rows.length}`);

  await exec(`update org_alignment_requests set admin_note = '社内メモ（本人に見せない）' where id = '${REQ_NAMED}';`);
  for (const [label, uid] of [['一般社員', UID.poster], ['別の一般社員', UID.other], ['会社の管理者', UID.admin], ['別会社の管理者', UID.adminB]]) {
    const direct = await tryAs(uid, (tx) => tx.query(`select admin_note from org_alignment_requests where id = '${REQ_NAMED}'`));
    check(`管理者メモ：${label}は、DBの直接参照で読めない`, !direct.ok && direct.code === '42501', direct.ok ? '読めた' : `拒否 ${direct.code}`);
  }
  const apiNote = await asServiceRole((tx) => tx.query(`select admin_note from org_alignment_requests where id = '${REQ_NAMED}'`));
  check('管理者メモ：API（サービスロール）からは読める（管理画面用）', apiNote.rows[0]?.admin_note === '社内メモ（本人に見せない）', '');
  const allowedCols = await asUser(UID.poster, (tx) => tx.query(`select id, status from org_alignment_requests where id = '${REQ_NAMED}'`));
  check('管理者メモ：利用者は依頼の表の他の列（状態など）は読める', allowedCols.rows.length === 1, `行数=${allowedCols.rows.length}`);

  const DRAFT_CASE = '10000000-0000-4000-8000-0000000000d1';
  await exec(`insert into org_alignment_cases (id, company_id, created_by, visibility_mode, status, situation_text, counterparty_type, counterparty_detail) values ('${DRAFT_CASE}', '${UID.companyA}', '${UID.other}', 'named', 'generated', '送信前の下書き本文', 'manager', '');`);
  const draftOwner = await asUser(UID.other, (tx) => tx.query(`select id from org_alignment_cases where id = '${DRAFT_CASE}'`));
  check('送信前の下書き：本人は自分の下書きを読める', draftOwner.rows.length === 1, `行数=${draftOwner.rows.length}`);
  const draftAdmin = await asUser(UID.admin, (tx) => tx.query(`select id from org_alignment_cases where id = '${DRAFT_CASE}'`));
  check('送信前の下書き：会社の管理者は、依頼が届くまで下書きを読めない', draftAdmin.rows.length === 0, `行数=${draftAdmin.rows.length}`);
  const draftPoster = await asUser(UID.poster, (tx) => tx.query(`select id from org_alignment_cases where id = '${DRAFT_CASE}'`));
  check('送信前の下書き：他の社員は下書きを読めない', draftPoster.rows.length === 0, `行数=${draftPoster.rows.length}`);
  const draftKept = await asServiceRole((tx) => tx.query(`select count(*)::int as n from org_alignment_cases where id = '${DRAFT_CASE}'`));
  check('送信前の下書き：既存の未送信データは削除されていない', draftKept.rows[0].n === 1, `件数=${draftKept.rows[0].n}`);

  const countCases = () => asServiceRole((tx) => tx.query(`select count(*)::int as n from org_alignment_cases`));
  const countReqs = () => asServiceRole((tx) => tx.query(`select count(*)::int as n from org_alignment_requests`));
  const before = { cases: (await countCases()).rows[0].n, reqs: (await countReqs()).rows[0].n };
  const caseJson = sqlQuote(JSON.stringify({ situationText: '届ける本文', myRecognitionText: '', idealText: '', expectationText: '', counterpartyType: 'manager', counterpartyDetail: '', aiResult: { title: 'x' } })) + '::jsonb';
  const KEY1 = 'client-key-0001-aaaa';
  const created = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.poster)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'named', ${sqlQuote('届ける要約')}, ${sqlQuote(KEY1)}) as r`);
  check('送信：投稿と依頼が一緒に作られる', created.ok && created.rows[0].r?.duplicate === false, created.ok ? '' : created.message);
  const afterCreate = { cases: (await countCases()).rows[0].n, reqs: (await countReqs()).rows[0].n };
  check('送信：投稿と依頼がそれぞれ1件増える', afterCreate.cases === before.cases + 1 && afterCreate.reqs === before.reqs + 1, `投稿 ${before.cases}→${afterCreate.cases}、依頼 ${before.reqs}→${afterCreate.reqs}`);
  const retry = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.poster)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'named', ${sqlQuote('届ける要約')}, ${sqlQuote(KEY1)}) as r`);
  check('再送：同じ送信の再送は、依頼を増やさず既存の依頼を返す', retry.ok && retry.rows[0].r?.duplicate === true && retry.rows[0].r?.requestId === created.rows[0].r?.requestId, retry.ok ? '' : retry.message);
  const afterRetry = { cases: (await countCases()).rows[0].n, reqs: (await countReqs()).rows[0].n };
  check('再送：投稿も依頼も増えていない', afterRetry.cases === afterCreate.cases && afterRetry.reqs === afterCreate.reqs, `投稿=${afterRetry.cases} 依頼=${afterRetry.reqs}`);
  const retryOther = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.other)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'named', ${sqlQuote('届ける要約')}, ${sqlQuote(KEY1)}) as r`);
  check('再送：他の社員は、別の人の送信キーで既存の依頼を読めない', !retryOther.ok && retryOther.code === '42501', retryOther.message);
  const beforeFail = { cases: (await countCases()).rows[0].n, reqs: (await countReqs()).rows[0].n };
  const emptySummary = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.poster)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'named', '   ', ${sqlQuote('client-key-0002-bbbb')}) as r`);
  const afterFail = { cases: (await countCases()).rows[0].n, reqs: (await countReqs()).rows[0].n };
  check('失敗：要約が空だと投稿も依頼も残らない（途中の失敗で部分保存しない）', !emptySummary.ok && emptySummary.code === '22023' && afterFail.cases === beforeFail.cases && afterFail.reqs === beforeFail.reqs, emptySummary.message);
  const notMember = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.adminB)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'named', ${sqlQuote('届ける要約')}, ${sqlQuote('client-key-0003-cccc')}) as r`);
  check('送信：別の会社の利用者は、投稿も依頼も作れない', !notMember.ok && notMember.code === '42501', notMember.message);
  const anonCreated = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.poster)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'anonymous', ${sqlQuote('匿名の要約')}, ${sqlQuote('client-key-0004-dddd')}) as r`);
  check('送信（匿名）：投稿者の名前は作成者列に残らず、保護領域に記録される', anonCreated.ok, anonCreated.ok ? '' : anonCreated.message);
  const anonRow = await asServiceRole((tx) => tx.query(`select c.created_by, o.user_id from org_alignment_requests r join org_alignment_cases c on c.id = r.case_id left join org_alignment_case_owners o on o.case_id = c.id where r.id = '${anonCreated.rows[0].r.requestId}'`));
  check('送信（匿名）：投稿の作成者列は空で、所有者は本人', anonRow.rows[0]?.created_by === null && anonRow.rows[0]?.user_id === UID.poster, JSON.stringify(anonRow.rows[0] ?? {}));
  for (const delivery of [created, anonCreated]) {
    const caseId = delivery.rows[0].r.caseId;
    const adminReads = await asUser(UID.admin, (tx) => tx.query(`select situation_text from org_alignment_cases where id = '${caseId}'`));
    const authorReads = await asUser(UID.poster, (tx) => tx.query(`select situation_text from org_alignment_cases where id = '${caseId}'`));
    check('送信後：管理者は元の投稿本文を直接読めない', adminReads.rows.length === 0, `行数=${adminReads.rows.length}`);
    check('送信後：本人は元の投稿本文を保持する', authorReads.rows[0]?.situation_text === '届ける本文', `行数=${authorReads.rows.length}`);
  }

  const submissionCounts = async () => (await db.query(`
    select
      (select count(*)::int from org_alignment_cases) as cases,
      (select count(*)::int from org_alignment_requests) as requests,
      (select count(*)::int from org_alignment_case_owners) as owners,
      (select count(*)::int from org_alignment_request_requesters) as requesters
  `)).rows[0];
  await exec(`
    create function test_reject_request_insert() returns trigger language plpgsql as $$
    begin
      if not exists (select 1 from org_alignment_case_owners where case_id = NEW.case_id) then
        raise exception 'test did not reach the request insert after the owner insert';
      end if;
      raise exception 'test request insert failure after owner insert';
    end $$;
    create trigger test_reject_request_insert before insert on org_alignment_requests
      for each row execute function test_reject_request_insert();
  `);
  const beforeInsertFailure = await submissionCounts();
  const insertFailure = await tryServiceFn(`select public.org_alignment_create_request(${sqlQuote(UID.poster)}, ${sqlQuote(UID.companyA)}, ${caseJson}, 'anonymous', '要約', 'client-key-test-fail') as r`);
  const afterInsertFailure = await submissionCounts();
  await exec('drop trigger test_reject_request_insert on org_alignment_requests; drop function test_reject_request_insert();');
  check('途中の失敗：所有者作成後に依頼の保存が失敗すると、投稿・依頼・保護領域の行が残らない',
    !insertFailure.ok &&
    insertFailure.message.includes('test request insert failure after owner insert') &&
    Object.keys(beforeInsertFailure).every((key) => beforeInsertFailure[key] === afterInsertFailure[key]),
    insertFailure.message);

  if (REQ_HANDLING_ROLLBACK) {
    const refused = await tryExec(REQ_HANDLING_ROLLBACK);
    if (!refused.ok) await exec('ROLLBACK;');
    check('依頼の対応：返答データがある間は、切り戻しSQLは実行されない（データを守る）', !refused.ok && refused.message.includes('has saved data'), refused.ok ? '実行された' : refused.message);
    const stillThere = await asServiceRole((tx) => tx.query(`select count(*)::int as n from org_alignment_request_messages`));
    check('依頼の対応：拒否された切り戻しで、返答データは残る', stillThere.rows[0].n > 0, `件数=${stillThere.rows[0].n}`);
    await exec('delete from org_alignment_request_messages; update org_alignment_requests set requester_read_at = null, client_request_key = null;');
    const summaryRefused = await tryExec(REQ_HANDLING_ROLLBACK);
    if (!summaryRefused.ok) await exec('ROLLBACK;');
    const preserved = await db.query("select submitted_summary from org_alignment_requests where id = $1", [created.rows[0].r.requestId]);
    check('返答がなくても、送信済み要約があれば切り戻しを拒否して要約を保全する',
      !summaryRefused.ok && summaryRefused.message.includes('has saved data') && preserved.rows[0]?.submitted_summary === '届ける要約',
      summaryRefused.ok ? '実行された' : summaryRefused.message);
    await exec('update org_alignment_requests set submitted_summary = null;');
    const rb = await tryExec(REQ_HANDLING_ROLLBACK);
    check('依頼の対応：第1段階のデータを空にしたあとは、切り戻しSQLが実行できる', rb.ok, rb.ok ? '' : rb.message);
    const left = await asServiceRole((tx) => tx.query(`select to_regclass('public.org_alignment_request_messages') is null as gone`));
    check('依頼の対応：切り戻し後は返答の表が無い', left.rows[0].gone === true, '');
    const afterRollback = await asUser(UID.admin, (tx) => tx.query(`select situation_text from org_alignment_cases where id = '${created.rows[0].r.caseId}'`));
    check('切り戻し：管理者に投稿原文の閲覧権限を戻さない', afterRollback.rows.length === 0, `行数=${afterRollback.rows.length}`);
    const noteAfterRollback = await tryAs(UID.poster, (tx) => tx.query('select admin_note from org_alignment_requests where id = $1', [REQ_NAMED]));
    check('切り戻し：依頼者に管理者メモの閲覧権限を戻さない', !noteAfterRollback.ok && noteAfterRollback.code === '42501', noteAfterRollback.ok ? '読めた' : noteAfterRollback.message);
  }
}

async function main() {
  await setup();
  await scenarioMain();
  const restrictedPosterIds = await loadHelper();
  await scenarioPreMigrationNewApp(restrictedPosterIds);
  if (MIGRATION) {
    try {
      await exec(MIGRATION);
    } catch (e) {
      console.error('migration適用エラー:', e.code, String(e.message).split('\n')[0], e.position ?? '');
      process.exit(3);
    }
    await scenarioAfterMigration();
    await announcementGuardCheck('migration後');
    await scenarioHistory('migration後');
    await helperCheck('migration後・新規の匿名投稿', restrictedPosterIds, [NEW_ANON_CASE], 'found');
    await helperCheck('migration後・既存の匿名投稿（作成者列が残る）', restrictedPosterIds, [LEGACY_ANON_CASE], 'found');
    await helperCheck('migration後・管理者にだけ共有', restrictedPosterIds, [MANAGER_CASE], 'found');
    if (ROLLBACK && !BACKFILL) await scenarioRollback(ROLLBACK);
    if (BACKFILL) {
      await scenarioBackfillGuard();
      try {
        await exec(BACKFILL);
      } catch (e) {
        console.error('backfill適用エラー:', e.code, String(e.message).split('\n')[0]);
        process.exit(4);
      }
      await scenarioAfterBackfill();
      await announcementGuardCheck('backfill後');
      await helperCheck('backfill後・既存の匿名投稿（作成者列は空）', restrictedPosterIds, [LEGACY_ANON_CASE], 'found');
      await scenarioHistory('backfill後');
      await scenarioRequestHandling();
      if (ROLLBACK) await scenarioRollback(ROLLBACK);
    }
  }
  const pass = results.filter((r) => r.pass).length;
  const lines = [
    '# 組織変革ルームの匿名性：隔離DB（PGlite）での検証（架空データ）',
    '',
    `- 実行: ${new Date().toISOString()}`,
    `- migration: ${process.env.ORG_ANON_MIGRATION ?? 'なし（現行のみ）'}`,
    `- backfill: ${process.env.ORG_ANON_BACKFILL ?? 'なし'}`,
    `- 結果: ${pass}/${results.length} 件が期待どおり`,
    '',
    ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
    '',
  ];
  const outDir = path.join(ROOT, 'eval/db/results-org-anonymity');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'summary.md'), lines.join('\n'));
  console.log(lines.join('\n'));
  await db.close();
  process.exit(pass === results.length ? 0 : 1);
}

main().catch(async (e) => {
  console.error('検証の実行に失敗:', e);
  process.exit(2);
});
