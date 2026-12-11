#!/usr/bin/env node

/**
 * Add only the code-required, fictional preview inputs to the two strategies
 * belonging to one completed STAGE4 security fixture run.
 *
 * Writes require explicit flags, staging-only ref guards, exact manifest ID
 * matching, an encrypted pre-change snapshot, and optimistic updated_at checks.
 * This script never deletes data and never writes to any other fixture row.
 */
import { createClient } from '@supabase/supabase-js';
import { createCipheriv, randomBytes } from 'node:crypto';
import { chmod, lstat, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const RUN_ID = '20261211-af41b94a-6093-46b8-8c27-e397323aebf6';
const RUN_DIR = resolve('.stage4-test-runs', RUN_ID);
const MANIFEST_PATH = join(RUN_DIR, 'manifest.json');
const BACKUP_PATH = join(RUN_DIR, 'strategy-before-preview-inputs.enc.json');

const REQUIRED_ARGS = ['--apply', '--confirm-stage4-preview-inputs'];
const SYNTHETIC_INPUT = {
  strength: '架空セキュリティ試験用。小規模チームが試作品を短期間で改良できる。',
  weakness: '架空セキュリティ試験用。検証データと専任人員が限られている。',
  opportunity: '架空セキュリティ試験用。顧客候補による小規模な試用機会がある。',
  threat: '架空セキュリティ試験用。仮説が外れれば投資回収が難しくなる。',
};

function stop(message) {
  console.error(`[STOP] ${message}`);
  process.exit(1);
}

function refFromUrl(value) {
  try {
    const url = new URL(value);
    const match = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
    if (url.protocol !== 'https:' || !match || (url.port && url.port !== '443')
        || url.username || url.password || url.search || url.hash
        || (url.pathname !== '/' && url.pathname !== '')) return null;
    return { ref: match[1], origin: url.origin };
  } catch { return null; }
}

function assertTarget() {
  const env = process.env;
  const target = refFromUrl(env.SUPABASE_URL);
  const publicTarget = refFromUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  if (env.APP_ENV !== 'staging' || env.NODE_USE_ENV_PROXY !== '1'
      || !target || !publicTarget || target.ref !== publicTarget.ref
      || target.origin !== publicTarget.origin
      || target.ref !== env.EXPECTED_SUPABASE_REF
      || target.ref !== env.STAGE4_FIXTURE_ALLOWED_REF
      || target.ref === env.PRODUCTION_SUPABASE_REF) {
    stop('growth-staging target guard failed');
  }
  return target;
}

function keyFromEnv() {
  const encoded = process.env.STAGE4_TEST_CREDENTIALS_KEY ?? '';
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) stop('credential encryption key format is invalid');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) stop('credential encryption key format is invalid');
  return key;
}

function encrypt(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: 'growth-shift-stage4-strategy-snapshot-v1',
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }, null, 2) + '\n';
}

async function writePrivateNew(path, content) {
  const rootStat = await lstat(RUN_DIR);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) stop('fixture run directory is unsafe');
  if (!path.startsWith(`${RUN_DIR}/`)) stop('snapshot path is outside the fixture directory');
  await writeFile(path, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await chmod(path, 0o600);
}

function uniqueTargetProject(row, manifest, companyKey) {
  if (!Array.isArray(row.departments)) stop(`company ${companyKey}: departments is not an array`);
  const matches = [];
  for (const department of row.departments) {
    if (!department || typeof department !== 'object' || !Array.isArray(department.projects)) continue;
    for (const project of department.projects) {
      if (project?.id === manifest.projects[companyKey]) matches.push({ department, project });
    }
  }
  if (matches.length !== 1) stop(`company ${companyKey}: manifest project ID is not unique in the synthetic strategy`);
  if (matches[0].department.name !== `STAGE4 security fixture ${companyKey.toUpperCase()}`
      || matches[0].project.name !== `Synthetic project ${companyKey.toUpperCase()}`) {
    stop(`company ${companyKey}: synthetic department/project labels do not match the fixture definition`);
  }
  return matches[0];
}

function patchSyntheticRow(row, manifest, companyKey) {
  const { project } = uniqueTargetProject(row, manifest, companyKey);
  const departments = structuredClone(row.departments);
  for (const department of departments) {
    for (const item of department.projects ?? []) {
      if (item.id === manifest.projects[companyKey]) {
        item.title = `Synthetic security test project ${companyKey.toUpperCase()}`;
      }
    }
  }
  return { ...SYNTHETIC_INPUT, departments, matchedProjectWasUntitled: !String(project.title ?? '').trim() };
}

async function main() {
  if (process.argv.slice(2).join(' ') !== REQUIRED_ARGS.join(' ')) {
    stop('requires exactly: --apply --confirm-stage4-preview-inputs');
  }
  const target = assertTarget();
  const serviceKey = process.env.STAGE4_STAGING_SERVICE_ROLE_KEY;
  if (!serviceKey) stop('staging-only management key is missing');
  const encryptionKey = keyFromEnv();
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  if (manifest.format !== 'growth-shift-stage4-fixtures-v1'
      || manifest.state !== 'complete' || manifest.runId !== RUN_ID
      || manifest.projectRef !== target.ref
      || !['a', 'b'].every((k) => manifest.companies?.[k] && manifest.strategies?.[k]
        && manifest.projects?.[k] && manifest.planDocuments?.[k])) {
    stop('fixture manifest does not match the approved test run');
  }
  if (manifest.strategyInputCompletion?.state) stop('strategy input completion already exists; refusing a repeat update');

  const client = createClient(process.env.SUPABASE_URL, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const ids = ['a', 'b'].map((k) => manifest.strategies[k]);
  const rowsResult = await client.from('strategy_data').select('*').in('id', ids);
  if (rowsResult.error || rowsResult.data?.length !== 2) stop('could not read exactly the two manifest strategies');
  const beforeRows = {};
  const patches = {};
  for (const companyKey of ['a', 'b']) {
    const row = rowsResult.data.find((x) => x.id === manifest.strategies[companyKey]
      && x.company_id === manifest.companies[companyKey]);
    if (!row || row.company_name !== `Synthetic STAGE4 security fixture ${companyKey.toUpperCase()}`
        || !Object.hasOwn(row, 'updated_at') || !Object.hasOwn(row, 'departments')
        || !['strength', 'weakness', 'opportunity', 'threat'].every((k) => Object.hasOwn(row, k))) {
      stop(`company ${companyKey}: exact synthetic identity or required columns do not match`);
    }
    beforeRows[companyKey] = row;
    patches[companyKey] = patchSyntheticRow(row, manifest, companyKey);
  }

  const snapshot = {
    runId: RUN_ID,
    projectRef: target.ref,
    savedAt: new Date().toISOString(),
    scope: ['strategy_data rows identified by manifest strategies.a/companies.a', 'strategy_data rows identified by manifest strategies.b/companies.b'],
    rows: beforeRows,
  };
  await writePrivateNew(BACKUP_PATH, encrypt(snapshot, encryptionKey));
  manifest.strategyInputCompletion = {
    state: 'backup_saved',
    backupFile: 'strategy-before-preview-inputs.enc.json',
    backupEncryption: 'aes-256-gcm',
    updatedColumns: ['strength', 'weakness', 'opportunity', 'threat', 'departments (target project title only)'],
    updatedAt: new Date().toISOString(),
    companies: {},
  };
  await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await chmod(MANIFEST_PATH, 0o600);

  for (const companyKey of ['a', 'b']) {
    const old = beforeRows[companyKey];
    const patch = { ...SYNTHETIC_INPUT, departments: patches[companyKey].departments };
    let update = client.from('strategy_data').update(patch)
      .eq('id', manifest.strategies[companyKey])
      .eq('company_id', manifest.companies[companyKey]);
    if (old.updated_at === null) stop(`company ${companyKey}: updated_at is null; cannot safely guard an update`);
    update = update.eq('updated_at', old.updated_at);
    const result = await update.select('id,company_id,updated_at,strength,weakness,opportunity,threat,departments').maybeSingle();
    if (result.error || !result.data) {
      manifest.strategyInputCompletion.state = 'partial';
      manifest.strategyInputCompletion.failedAt = companyKey;
      await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      await chmod(MANIFEST_PATH, 0o600);
      stop(`company ${companyKey}: guarded update failed; no retry or rollback attempted`);
    }
    const actual = result.data;
    const expected = patch;
    if (actual.id !== old.id || actual.company_id !== old.company_id
        || !Object.entries(SYNTHETIC_INPUT).every(([k, v]) => actual[k] === v)
        || !isDeepStrictEqual(actual.departments, expected.departments)) {
      manifest.strategyInputCompletion.state = 'partial';
      manifest.strategyInputCompletion.failedAt = `${companyKey}:postcheck`;
      await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      await chmod(MANIFEST_PATH, 0o600);
      stop(`company ${companyKey}: post-update value check failed; no retry or rollback attempted`);
    }
    manifest.strategyInputCompletion.companies[companyKey] = 'complete';
    manifest.strategyInputCompletion.state = companyKey === 'b' ? 'complete' : 'updating';
    await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await chmod(MANIFEST_PATH, 0o600);
  }
  console.log(`[DONE] run=${RUN_ID}; updated only the two manifest strategies; encrypted pre-change snapshot saved; no deletes or retries.`);
  console.log('[DONE] Added the four required SWOT strings and a non-empty title to each existing synthetic project.');
}

main().catch(() => {
  console.error('[STOP] input completion stopped; inspect the private fixture manifest; no retry was attempted.');
  process.exitCode = 1;
});
