#!/usr/bin/env node

/**
 * Create isolated, fictional STAGE4 security-test fixtures in growth-staging.
 *
 * Safe by default: `node scripts/prepare-stage4-staging-fixtures.mjs --plan`
 * performs local validation only. Writes require both `--apply` and
 * `--confirm-staging-fixtures` plus explicit staging-only environment checks.
 * This script never deletes data and never logs passwords or JWTs.
 */

import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_ROOT = join(REPO_ROOT, '.stage4-test-runs');
const REQUIRED_PUBLIC_ENV = [
  'APP_ENV',
  'EXPECTED_SUPABASE_REF',
  'STAGE4_FIXTURE_ALLOWED_REF',
  'PRODUCTION_SUPABASE_REF',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NODE_USE_ENV_PROXY',
];

const ROLES = [
  { key: 'admin_a', role: 'admin', companyKey: 'a' },
  { key: 'manager_a', role: 'manager', companyKey: 'a' },
  { key: 'member_a', role: 'member', companyKey: 'a' },
  { key: 'other_company_b', role: 'admin', companyKey: 'b' },
  { key: 'unaffiliated', role: null, companyKey: null },
];

const TABLES = {
  companies: ['id', 'name', 'created_by'],
  company_members: ['company_id', 'user_id', 'role'],
  strategy_data: [
    'id', 'company_id', 'user_id', 'updated_by', 'created_at', 'updated_at', 'company_name', 'departments',
  ],
  stage4_plan_documents: [
    'id', 'company_id', 'strategy_id', 'project_id', 'status', 'version', 'ai_draft', 'user_edits',
    'adopted', 'adoption', 'regulatory', 'started', 'start_info', 'created_by', 'updated_by',
  ],
  stage4_plan_document_events: [
    'id', 'document_id', 'company_id', 'strategy_id', 'project_id', 'action', 'version', 'actor_user_id',
  ],
};
const COUNT_COLUMNS = {
  companies: 'id',
  company_members: 'company_id',
  strategy_data: 'id',
};
const COUNTED_TABLES = ['companies', 'company_members', 'strategy_data'];
const EXPECTED_COUNT_DELTAS = {
  companies: 2,
  company_members: 4,
  strategy_data: 2,
};

function fail(message) {
  console.error(`[STOP] ${message}`);
  process.exit(1);
}

function refFromUrl(value) {
  try {
    const url = new URL(value);
    const match = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
    if (url.protocol !== 'https:' || !match || (url.port && url.port !== '443') || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return { ref: match[1], origin: url.origin };
  } catch {
    return null;
  }
}

function validateTarget() {
  const env = process.env;
  const missing = REQUIRED_PUBLIC_ENV.filter((name) => !env[name]);
  if (missing.length) fail(`必要な環境変数が不足しています: ${missing.join(', ')}`);
  if (env.APP_ENV !== 'staging') fail('APP_ENV が staging ではありません。');
  if (env.NODE_USE_ENV_PROXY !== '1') fail('NODE_USE_ENV_PROXY=1 が必要です。');
  if (!/^[a-z0-9]{20}$/.test(env.EXPECTED_SUPABASE_REF)) fail('EXPECTED_SUPABASE_REF の形式が不正です。');
  if (!/^[a-z0-9]{20}$/.test(env.STAGE4_FIXTURE_ALLOWED_REF)) fail('STAGE4_FIXTURE_ALLOWED_REF の形式が不正です。');
  if (!/^[a-z0-9]{20}$/.test(env.PRODUCTION_SUPABASE_REF)) fail('PRODUCTION_SUPABASE_REF の形式が不正です。');

  const publicTarget = refFromUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  const serverTarget = refFromUrl(env.SUPABASE_URL);
  if (!publicTarget || !serverTarget) fail('接続URLは標準のHTTPS Supabase project URLである必要があります。');
  if (publicTarget.origin !== serverTarget.origin || publicTarget.ref !== serverTarget.ref) {
    fail('ブラウザー用とサーバー用のSupabase URLが一致しません。');
  }
  if (publicTarget.ref !== env.EXPECTED_SUPABASE_REF) fail('URLが設定済みstaging Project refと一致しません。');
  if (publicTarget.ref !== env.STAGE4_FIXTURE_ALLOWED_REF) fail('URLがSTAGE4 fixture専用許可refと一致しません。');
  if (publicTarget.ref === env.PRODUCTION_SUPABASE_REF) fail('本番Project refへの接続は拒否しました。');
  if (env.STAGE4_STAGING_SERVICE_ROLE_KEY) {
    for (const [name, value] of Object.entries(env)) {
      if (name.startsWith('NEXT_PUBLIC_') && value && (name.includes('SERVICE_ROLE') || value === env.STAGE4_STAGING_SERVICE_ROLE_KEY)) {
        fail(`service_roleキーが公開変数 ${name} に設定されています。`);
      }
    }
  }

  return { ref: publicTarget.ref, origin: publicTarget.origin };
}

function parseArgs() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const confirmed = args.includes('--confirm-staging-fixtures');
  const plan = args.includes('--plan');
  const unknown = args.filter((arg) => !['--plan', '--apply', '--confirm-staging-fixtures'].includes(arg));
  if (unknown.length) fail('引数が不正です。');
  if (plan && apply) fail('--plan と --apply は同時に指定できません。');
  if (apply !== confirmed) fail('書き込みには --apply --confirm-staging-fixtures の両方が必要です。');
  return { apply };
}

function makeRunId() {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  return `${day}-${randomUUID()}`;
}

function credentialKey() {
  const encoded = process.env.STAGE4_TEST_CREDENTIALS_KEY ?? '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) fail('STAGE4_TEST_CREDENTIALS_KEY は32-byte鍵のbase64表現で設定してください。');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) fail('STAGE4_TEST_CREDENTIALS_KEY の形式が不正です。');
  return key;
}

function encryptCredentials(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: 'growth-shift-stage4-credentials-v1',
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: encrypted.toString('base64'),
  }, null, 2) + '\n';
}

async function secureWrite(filePath, text) {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tempPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await chmod(tempPath, 0o600);
  await rename(tempPath, filePath);
  await chmod(filePath, 0o600);
}

async function createPrivateRunDir(runId) {
  try {
    execFileSync('git', ['check-ignore', '--quiet', '.stage4-test-runs/'], { cwd: REPO_ROOT, stdio: 'ignore' });
  } catch {
    fail('秘密記録先がGit管理外と確認できません。');
  }
  await mkdir(OUTPUT_ROOT, { recursive: true, mode: 0o700 });
  const rootStat = await lstat(OUTPUT_ROOT);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail('記録先ルートが安全でないため停止しました。');
  await chmod(OUTPUT_ROOT, 0o700);
  const runDir = join(OUTPUT_ROOT, runId);
  try {
    await mkdir(runDir, { mode: 0o700 });
  } catch (error) {
    if (error?.code === 'EEXIST') fail('この実行IDのローカル記録が既にあります。別の実行IDでやり直してください。');
    throw error;
  }
  const st = await lstat(runDir);
  if (st.isSymbolicLink() || !st.isDirectory()) fail('記録先ディレクトリが安全でないため停止しました。');
  await chmod(runDir, 0o700);
  return runDir;
}

function authEmail(runId, roleKey) {
  return `stg4sec+${runId}-${roleKey}@example.invalid`;
}

function strategyDepartments(runId, companyKey) {
  const projectId = `stg4sec-${runId}-${companyKey}-project`;
  return {
    projectId,
    departments: [{
      id: `stg4sec-${runId}-${companyKey}-department`,
      name: `STAGE4 security fixture ${companyKey.toUpperCase()}`,
      projects: [{ id: projectId, name: `Synthetic project ${companyKey.toUpperCase()}` }],
    }],
  };
}

async function expectNoError(result, stage) {
  if (!result || result.error) {
    const error = result?.error;
    const postgresCode = /^[0-9A-Z]{5}$/.test(String(error?.code ?? '')) ? String(error.code) : null;
    const httpStatus = Number.isInteger(result?.status) ? result.status
      : Number.isInteger(error?.status) ? error.status : null;
    throw Object.assign(new Error(`stage=${stage}`), {
      safeCode: postgresCode ?? (httpStatus ? `http_${httpStatus}` : 'unknown'),
      safeStage: stage,
      safeHttpStatus: httpStatus,
      safePostgresCode: postgresCode,
    });
  }
  return result.data;
}

async function countRows(client, table) {
  const { count, error, status } = await client.from(table).select(COUNT_COLUMNS[table], { count: 'exact', head: true });
  if (error) {
    const postgresCode = /^[0-9A-Z]{5}$/.test(String(error.code ?? '')) ? String(error.code) : null;
    const httpStatus = Number.isInteger(status) ? status : Number.isInteger(error.status) ? error.status : null;
    throw Object.assign(new Error(`stage=count:${table}`), {
      safeCode: postgresCode ?? (httpStatus ? `http_${httpStatus}` : 'unknown'),
      safeStage: `count:${table}`,
      safeHttpStatus: httpStatus,
      safePostgresCode: postgresCode,
    });
  }
  return count ?? 0;
}

async function preflight(client, origin, serviceKey, runId) {
  const keyCheck = await fetch(`${origin}/auth/v1/settings`, {
    method: 'GET',
    headers: { apikey: serviceKey },
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  });
  await keyCheck.body?.cancel();
  if (!keyCheck.ok) throw Object.assign(new Error('stage=staging_service_key_check'), {
    safeCode: `http_${keyCheck.status}`,
    safeStage: 'staging_service_key_check',
    safeHttpStatus: keyCheck.status,
  });

  // These three tables are readable by service_role in staging. The STAGE4
  // tables intentionally are not; inspect their column metadata via OpenAPI below.
  for (const table of COUNTED_TABLES) {
    const columns = TABLES[table];
    const { error, status } = await client.from(table).select(columns.join(',')).limit(0);
    if (error) {
      const postgresCode = /^[0-9A-Z]{5}$/.test(String(error.code ?? '')) ? String(error.code) : null;
      const httpStatus = Number.isInteger(status) ? status : Number.isInteger(error.status) ? error.status : null;
      throw Object.assign(new Error(`stage=schema:${table}`), {
        safeCode: postgresCode ?? (httpStatus ? `http_${httpStatus}` : 'unknown'),
        safeStage: `schema:${table}`,
        safeHttpStatus: httpStatus,
        safePostgresCode: postgresCode,
      });
    }
  }

  // Confirm the columns used by the fixture inserts before creating Auth users.
  // The project OpenAPI document exposes table columns without reading row data.
  const openApi = await fetch(`${origin}/rest/v1/`, {
    method: 'GET',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/openapi+json',
    },
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  });
  if (!openApi.ok) throw Object.assign(new Error('stage=openapi'), {
    safeCode: `http_${openApi.status}`,
    safeStage: 'openapi',
    safeHttpStatus: openApi.status,
  });
  const spec = await openApi.json();
  const tableSchemas = spec?.definitions ?? spec?.components?.schemas ?? {};
  for (const [table, columns] of Object.entries(TABLES)) {
    const properties = tableSchemas[table]?.properties;
    if (!properties || columns.some((column) => !(column in properties))) {
      throw Object.assign(new Error(`stage=schema_openapi:${table}`), {
        safeCode: 'required_column_missing',
        safeStage: `schema_openapi:${table}`,
      });
    }
  }

  const tag = `STAGE4-SEC-${runId}-`;
  const existing = await client.from('companies').select('id').like('name', `${tag}%`).limit(1);
  if (existing.error) {
    const postgresCode = /^[0-9A-Z]{5}$/.test(String(existing.error.code ?? '')) ? String(existing.error.code) : null;
    const httpStatus = Number.isInteger(existing.status) ? existing.status
      : Number.isInteger(existing.error.status) ? existing.error.status : null;
    throw Object.assign(new Error('stage=run_id_collision_check'), {
      safeCode: postgresCode ?? (httpStatus ? `http_${httpStatus}` : 'unknown'),
      safeStage: 'run_id_collision_check',
      safeHttpStatus: httpStatus,
      safePostgresCode: postgresCode,
    });
  }
  if (existing.data?.length) throw Object.assign(new Error('stage=run_id_collision'), { safeCode: 'tag_exists', safeStage: 'run_id_collision' });

  const counts = {};
  for (const table of COUNTED_TABLES) counts[table] = await countRows(client, table);
  return counts;
}

async function insertCompany(client, userId, companyName, stage, onCompanyCreated, onAdminMembershipCreated) {
  const companyId = randomUUID();
  const result = await client.from('companies').insert({
    id: companyId,
    name: companyName,
    created_by: userId,
  }).select('id').single();
  const data = await expectNoError(result, `${stage}:company`);
  if (data?.id !== companyId) throw Object.assign(new Error(`stage=${stage}:company`), { safeCode: 'company_id_mismatch' });
  await onCompanyCreated(companyId);

  // The company and its initial admin membership are separate REST requests.
  // Record the company ID first so a partial failure is identifiable and never retried blindly.
  await expectNoError(await client.from('company_members').insert({
    company_id: companyId,
    user_id: userId,
    role: 'admin',
  }), `${stage}:admin_membership`);
  await onAdminMembershipCreated(companyId);
  return companyId;
}

async function signInForFixture(url, publishableKey, email, password, expectedUserId) {
  const signinClient = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const result = await signinClient.auth.signInWithPassword({ email, password });
  if (result.error || !result.data.session?.access_token || !result.data.user?.id) {
    throw Object.assign(new Error('stage=fixture_signin'), { safeCode: String(result.error?.status ?? result.error?.code ?? 'no_session') });
  }
  if (result.data.user.id !== expectedUserId || result.data.session.user.id !== expectedUserId) {
    throw Object.assign(new Error('stage=fixture_signin'), { safeCode: 'signin_user_id_mismatch' });
  }
  // persistSession:false keeps the session in the client's in-memory store only.
  // Reuse this client so PostgREST obtains the real user JWT from that session.
  return signinClient;
}

async function main() {
  const { apply } = parseArgs();
  const target = validateTarget();
  const runId = makeRunId();

  if (!apply) {
    console.log(`[PLAN] staging target checks passed; run=${runId}`);
    console.log('[PLAN] 5 confirmed Auth users; 2 synthetic companies; 4 memberships; 2 strategies; 2 DRAFT plans. No network or files changed.');
    console.log('[PLAN] --apply additionally requires STAGE4_STAGING_SERVICE_ROLE_KEY and STAGE4_TEST_CREDENTIALS_KEY.');
    process.exit(0);
  }

  const serviceKey = process.env.STAGE4_STAGING_SERVICE_ROLE_KEY;
  if (!serviceKey) fail('STAGE4_STAGING_SERVICE_ROLE_KEY がありません。');
  const encryptionKey = credentialKey();
  const outputDir = await createPrivateRunDir(runId);
  const manifestPath = join(outputDir, 'manifest.json');
  const credentialsPath = join(outputDir, 'credentials.enc.json');
  const credentials = Object.fromEntries(ROLES.map((account) => [account.key, {
    email: authEmail(runId, account.key),
    password: randomBytes(32).toString('base64url'),
  }]));

  const manifest = {
    format: 'growth-shift-stage4-fixtures-v1',
    runId,
    projectRef: target.ref,
    state: 'preflight',
    createdAt: new Date().toISOString(),
    accounts: Object.fromEntries(ROLES.map((account) => [account.key, {
      email: credentials[account.key].email,
      intendedRole: account.role,
      company: account.companyKey,
      userId: null,
      state: 'planned',
      loginVerified: false,
    }])),
    companies: { a: null, b: null },
    memberships: [],
    strategies: {},
    projects: {},
    planDocuments: {},
    planAuditEvents: {},
    countsBefore: null,
    countsAfter: null,
    countDeltas: null,
    failedAt: null,
    safeErrorCode: null,
  };

  // Persist encrypted passwords and an ID-only manifest before the first remote write.
  await secureWrite(credentialsPath, encryptCredentials({ runId, accounts: credentials }, encryptionKey));
  await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const admin = createClient(process.env.SUPABASE_URL, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  let stage = 'preflight';
  try {
    manifest.countsBefore = await preflight(admin, target.origin, serviceKey, runId);
    manifest.state = 'creating_auth_users';
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    for (const account of ROLES) {
      stage = `auth_user:${account.key}`;
      const { data, error } = await admin.auth.admin.createUser({
        email: credentials[account.key].email,
        password: credentials[account.key].password,
        email_confirm: true,
        user_metadata: { test_run_id: runId, test_scope: 'stage4-security-fixture', test_role: account.key },
      });
      if (error || !data?.user?.id) throw Object.assign(new Error(`stage=${stage}`), { safeCode: String(error?.status ?? error?.code ?? 'missing_user_id') });
      manifest.accounts[account.key].userId = data.user.id;
      manifest.accounts[account.key].state = data.user.email_confirmed_at ? 'created_confirmed' : 'created_unconfirmed';
      await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      if (!data.user.email_confirmed_at) throw Object.assign(new Error(`stage=${stage}`), { safeCode: 'email_not_confirmed' });
    }

    manifest.state = 'verifying_auth_logins';
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    for (const account of ROLES) {
      stage = `auth_signin:${account.key}`;
      await signInForFixture(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        credentials[account.key].email,
        credentials[account.key].password,
        manifest.accounts[account.key].userId,
      );
      manifest.accounts[account.key].loginVerified = true;
      await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    }

    stage = 'company:a';
    manifest.companies.a = await insertCompany(
      admin,
      manifest.accounts.admin_a.userId,
      `STAGE4-SEC-${runId}-A`,
      stage,
      async (companyId) => {
        manifest.companies.a = companyId;
        await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      },
      async (companyId) => {
        manifest.memberships.push({ company: 'a', account: 'admin_a', role: 'admin' });
        await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      },
    );
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    stage = 'company:b';
    manifest.companies.b = await insertCompany(
      admin,
      manifest.accounts.other_company_b.userId,
      `STAGE4-SEC-${runId}-B`,
      stage,
      async (companyId) => {
        manifest.companies.b = companyId;
        await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      },
      async (companyId) => {
        manifest.memberships.push({ company: 'b', account: 'other_company_b', role: 'admin' });
        await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      },
    );
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    stage = 'memberships:a';
    const memberRows = [
      { company_id: manifest.companies.a, user_id: manifest.accounts.manager_a.userId, role: 'manager' },
      { company_id: manifest.companies.a, user_id: manifest.accounts.member_a.userId, role: 'member' },
    ];
    await expectNoError(await admin.from('company_members').insert(memberRows), stage);
    manifest.memberships.push(
      { company: 'a', account: 'manager_a', role: 'manager' },
      { company: 'a', account: 'member_a', role: 'member' },
    );
    manifest.state = 'creating_strategy_fixtures';
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    for (const companyKey of ['a', 'b']) {
      const accountKey = companyKey === 'a' ? 'admin_a' : 'other_company_b';
      const userId = manifest.accounts[accountKey].userId;
      const strategyId = randomUUID();
      const project = strategyDepartments(runId, companyKey);
      stage = `strategy:${companyKey}`;
      const strategyResult = await admin.from('strategy_data').insert({
        id: strategyId,
        company_id: manifest.companies[companyKey],
        user_id: userId,
        updated_by: userId,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        company_name: `Synthetic STAGE4 security fixture ${companyKey.toUpperCase()}`,
        departments: project.departments,
      }).select('id').single();
      const strategyRows = await expectNoError(strategyResult, stage);
      if (strategyRows?.id !== strategyId) throw Object.assign(new Error(`stage=${stage}`), { safeCode: 'strategy_id_mismatch' });
      manifest.strategies[companyKey] = strategyRows.id;
      manifest.projects[companyKey] = project.projectId;
      await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    }

    manifest.state = 'creating_plan_documents';
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    for (const companyKey of ['a', 'b']) {
      const accountKey = companyKey === 'a' ? 'admin_a' : 'other_company_b';
      stage = `admin_signin:${companyKey}`;
      const userClient = await signInForFixture(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        credentials[accountKey].email,
        credentials[accountKey].password,
        manifest.accounts[accountKey].userId,
      );
      stage = `plan_document:${companyKey}`;
      const row = await userClient.from('stage4_plan_documents').insert({
        company_id: manifest.companies[companyKey],
        strategy_id: manifest.strategies[companyKey],
        project_id: manifest.projects[companyKey],
        status: 'DRAFT',
        version: 1,
        ai_draft: { title: `Synthetic plan ${companyKey.toUpperCase()}`, test_run_id: runId },
        user_edits: {},
        adopted: false,
        adoption: null,
        regulatory: {},
        started: false,
        start_info: null,
        created_by: manifest.accounts[accountKey].userId,
        updated_by: manifest.accounts[accountKey].userId,
      }).select('id').single();
      const doc = await expectNoError(row, stage);
      if (!doc?.id) throw Object.assign(new Error(`stage=${stage}`), { safeCode: 'missing_document_id' });
      manifest.planDocuments[companyKey] = doc.id;
      await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

      stage = `audit_event_check:${companyKey}`;
      const auditResult = await userClient.from('stage4_plan_document_events')
        .select('id,action,actor_user_id')
        .eq('document_id', doc.id)
        .eq('company_id', manifest.companies[companyKey]);
      const auditRows = await expectNoError(auditResult, stage);
      if (auditRows?.length !== 1 || auditRows[0].action !== 'GENERATED'
          || auditRows[0].actor_user_id !== manifest.accounts[accountKey].userId) {
        throw Object.assign(new Error(`stage=${stage}`), { safeCode: 'audit_event_mismatch', safeStage: stage });
      }
      manifest.planAuditEvents[companyKey] = {
        id: auditRows[0].id,
        action: auditRows[0].action,
        actorUserId: auditRows[0].actor_user_id,
        verified: true,
      };
      await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    }

    stage = 'counts_after';
    for (const table of COUNTED_TABLES) manifest.countsAfter ??= {};
    for (const table of COUNTED_TABLES) manifest.countsAfter[table] = await countRows(admin, table);
    manifest.countDeltas = Object.fromEntries(COUNTED_TABLES.map((table) => [
      table,
      manifest.countsAfter[table] - manifest.countsBefore[table],
    ]));
    const unexpectedDelta = Object.entries(EXPECTED_COUNT_DELTAS).find(([table, expected]) => manifest.countDeltas[table] !== expected);
    if (unexpectedDelta) throw Object.assign(new Error('stage=post_create_count_check'), { safeCode: `count_delta_mismatch:${unexpectedDelta[0]}` });
    manifest.state = 'complete';
    await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`[DONE] run=${runId}; synthetic fixture IDs recorded in the private manifest.`);
    console.log('[DONE] Credentials are AES-GCM encrypted in the Git-ignored run directory; no password or JWT was printed.');
  } catch (error) {
    manifest.state = 'partial';
    manifest.failedAt = error?.safeStage ?? stage;
    manifest.safeErrorCode = error?.safeCode ?? 'unexpected_error';
    manifest.safeHttpStatus = error?.safeHttpStatus ?? null;
    manifest.safePostgresCode = error?.safePostgresCode ?? null;
    manifest.countsAfter = {};
    try {
      for (const table of COUNTED_TABLES) manifest.countsAfter[table] = await countRows(admin, table);
    } catch {
      manifest.countsAfter = null;
    }
    try { await secureWrite(manifestPath, JSON.stringify(manifest, null, 2) + '\n'); } catch { /* Preserve the original manifest; never cleanup. */ }
    console.error(`[STOP] partial run=${runId}; operation=${manifest.failedAt}; http_status=${manifest.safeHttpStatus ?? 'none'}; postgres_code=${manifest.safePostgresCode ?? 'none'}; no automatic cleanup was attempted.`);
    console.error(`[STOP] Inspect the private manifest at ${manifestPath}; safe error code=${manifest.safeErrorCode}.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const code = error?.safeCode ?? error?.code ?? 'unexpected_error';
  console.error(`[STOP] preparation stopped before completion; error code=${String(code)}.`);
  process.exitCode = 1;
});
