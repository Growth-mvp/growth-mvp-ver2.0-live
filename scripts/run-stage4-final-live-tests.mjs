#!/usr/bin/env node

/**
 * Bounded live STAGE4 security tests for the one approved synthetic staging run.
 * Uses real Auth JWTs and the local application server; never uses service_role
 * from this test client. One preview request per role/company; no retries.
 */
import { createClient } from '@supabase/supabase-js';
import { createDecipheriv, createHash, createHmac } from 'node:crypto';
import { chmod, lstat, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const RUN_ID = '20261211-af41b94a-6093-46b8-8c27-e397323aebf6';
const RUN_DIR = resolve('.stage4-test-runs', RUN_ID);
const RESULT_PATH = join(RUN_DIR, 'version-bound-live-test-results.json');
const LOCAL_ORIGIN = 'http://127.0.0.1:3000';
const RESULT = [];
let saveTail = Promise.resolve();

function refFromUrl(value) {
  try {
    const u = new URL(value);
    const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname);
    if (u.protocol !== 'https:' || !m || (u.port && u.port !== '443') || u.username || u.password
        || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    return { ref: m[1], origin: u.origin };
  } catch { return null; }
}

function assertTargetAndRuntime() {
  const e = process.env;
  const target = refFromUrl(e.SUPABASE_URL);
  const publicTarget = refFromUrl(e.NEXT_PUBLIC_SUPABASE_URL);
  if (e.APP_ENV !== 'staging' || e.NODE_USE_ENV_PROXY !== '1' || !target || !publicTarget
      || target.ref !== publicTarget.ref || target.origin !== publicTarget.origin
      || target.ref !== e.EXPECTED_SUPABASE_REF || target.ref !== e.STAGE4_FIXTURE_ALLOWED_REF
      || target.ref === e.PRODUCTION_SUPABASE_REF) throw new Error('staging_target_guard_failed');
  if (e.STAGE4_PLAN_API_ENABLED !== 'true' || !e.STAGE4_PREVIEW_SECRET || !e.OPENAI_API_KEY
      || e.STAGE4_PLAN_MODEL_MOCK === 'true' || !e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('live_stage4_settings_missing');
  }
  const keyText = e.STAGE4_TEST_CREDENTIALS_KEY ?? '';
  const key = Buffer.from(keyText, 'base64');
  if (!/^[A-Za-z0-9+/]{43}=$/.test(keyText) || key.length !== 32 || key.toString('base64') !== keyText) {
    throw new Error('fixture_credential_key_invalid');
  }
  return target;
}

function safeErrorCode(error) {
  const code = String(error?.code ?? '');
  return /^[0-9A-Z]{5}$/.test(code) ? code : 'request_error';
}

async function persist(manifest) {
  saveTail = saveTail.then(async () => {
    const doc = {
      format: 'growth-shift-stage4-final-live-test-v1',
      runId: RUN_ID,
      projectRef: manifest.projectRef,
      updatedAt: new Date().toISOString(),
      testResults: RESULT,
    };
    await writeFile(RESULT_PATH, JSON.stringify(doc, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await chmod(RESULT_PATH, 0o600);
  });
  await saveTail;
}

async function record(manifest, name, result, details = {}) {
  const item = { test: name, result, ...details, at: new Date().toISOString() };
  RESULT.push(item);
  console.log(JSON.stringify({ test: name, result, ...details }));
  await persist(manifest);
}

async function decryptCredentials() {
  const envelope = JSON.parse(await readFile(join(RUN_DIR, 'credentials.enc.json'), 'utf8'));
  if (envelope.format !== 'growth-shift-stage4-credentials-v1' || envelope.algorithm !== 'aes-256-gcm') {
    throw new Error('credential_envelope_invalid');
  }
  const key = Buffer.from(process.env.STAGE4_TEST_CREDENTIALS_KEY, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]);
  const value = JSON.parse(plaintext.toString('utf8'));
  if (value.runId !== RUN_ID || !value.accounts) throw new Error('credential_run_mismatch');
  return value.accounts;
}

function assertManifest(manifest, target) {
  if (manifest.format !== 'growth-shift-stage4-fixtures-v1' || manifest.state !== 'complete'
      || manifest.runId !== RUN_ID || manifest.projectRef !== target.ref
      || manifest.strategyInputCompletion?.state !== 'complete'
      || ['a', 'b'].some((k) => !manifest.planDocuments?.[k] || !manifest.strategies?.[k]
        || !manifest.projects?.[k] || !manifest.companies?.[k])) throw new Error('fixture_manifest_incomplete');
}

function rowColumns() {
  return 'id,company_id,strategy_id,project_id,status,version,ai_draft,user_edits,adopted,started,created_by,updated_by,updated_at';
}

async function snapshot(client, documentId) {
  const row = await client.from('stage4_plan_documents').select(rowColumns()).eq('id', documentId).maybeSingle();
  if (row.error || !row.data) throw new Error(`doc_read_${safeErrorCode(row.error)}`);
  const events = await client.from('stage4_plan_document_events')
    .select('id,document_id,company_id,strategy_id,project_id,action,version,actor_user_id,created_at')
    .eq('document_id', documentId).order('created_at', { ascending: true }).order('id', { ascending: true });
  if (events.error) throw new Error(`event_read_${safeErrorCode(events.error)}`);
  return { row: row.data, events: events.data ?? [] };
}

async function api(roleToken, path, body) {
  try {
    const response = await fetch(`${LOCAL_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${roleToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(300_000),
    });
    let data = {};
    try { data = await response.json(); } catch { /* redacted empty response */ }
    return { http: response.status, data };
  } catch {
    return { http: 0, data: {}, transportFailed: true };
  }
}

function useBody(key, expectedVersion, preview, extra = {}) {
  return {
    ...key,
    expectedVersion,
    draft: preview.draft,
    previewToken: preview.token,
    ...extra,
  };
}

function legacyVersionlessToken(secret, key, draft, nowMs = Date.now()) {
  // Authentically MACed legacy-format token, generated only for rejection test.
  // It deliberately omits `version` to verify backward-incompatible rejection.
  const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex');
  const claims = { key, draft: digest, exp: nowMs + (30 * 60 * 1000) };
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const mac = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

function apiSummary(response) {
  // Record only bounded status fields. Never persist response text, draft, token,
  // credentials, model output, or provider diagnostics.
  const status = typeof response.data?.status === 'string' ? response.data.status : null;
  const error = typeof response.data?.error === 'string' ? response.data.error : null;
  return { httpStatus: response.http, apiStatus: status, apiError: error };
}

async function unchangedAfter(manifest, name, roleClient, roleToken, key, documentId, before, body, expectedHttp, expectedApiStatus, otherClient, otherDocId, otherBefore) {
  const response = await api(roleToken, '/api/stage4/plan-documents/use-draft', body);
  const responseOk = response.http === expectedHttp
    && (expectedApiStatus === null || response.data?.status === expectedApiStatus)
    && (name !== 'unsigned_request' || response.data?.error === 'Invalid input');
  const after = await snapshot(roleClient, documentId);
  const otherAfter = await snapshot(otherClient, otherDocId);
  const unchanged = isDeepStrictEqual(after, before) && isDeepStrictEqual(otherAfter, otherBefore);
  if (!unchanged) {
    await record(manifest, name, 'FAIL', { reason: 'unexpected_fixture_or_audit_change', ...apiSummary(response) });
    throw new Error('security_state_change_detected');
  }
  await record(manifest, name, responseOk ? 'PASS' : 'FAIL', { stateUnchanged: true, ...apiSummary(response) });
  return responseOk;
}

async function preview(manifest, name, token, key) {
  const response = await api(token, '/api/stage4/plan-documents/preview', key);
  const value = response.data;
  if (response.http !== 200 || value?.status !== 'PREVIEW'
      || !value?.previewToken || !value?.draft || typeof value.draft !== 'object' || Array.isArray(value.draft)) {
    await record(manifest, name, 'FAIL', {
      reason: 'preview_not_generated_or_invalid',
      httpStatus: response.http,
      apiStatus: typeof value?.status === 'string' ? value.status : null,
      cause: typeof value?.cause === 'string' ? value.cause : null,
      messagesCount: Array.isArray(value?.messages) ? value.messages.length : null,
    });
    return null;
  }
  if (!Number.isSafeInteger(value.expectedVersion) || value.expectedVersion < 1) {
    await record(manifest, name, 'FAIL', { reason: 'preview_version_missing_or_invalid' });
    return null;
  }
  await record(manifest, name, 'PASS', { liveProviderResponse: true, signedPreviewPresent: true });
  return { draft: value.draft, token: value.previewToken, expectedVersion: value.expectedVersion };
}

async function appliedCheck(manifest, name, client, docId, expected, previewValue, actorId) {
  const after = await snapshot(client, docId);
  const row = after.row;
  const event = after.events.filter((x) => x.action === 'DRAFT_REPLACED'
    && x.version === expected.version + 1 && x.actor_user_id === actorId);
  if (row.version !== expected.version + 1 || row.status !== 'DRAFT' || row.started
      || row.updated_by !== actorId || !isDeepStrictEqual(row.ai_draft, previewValue.draft)
      || event.length !== 1) {
    await record(manifest, name, 'FAIL', { reason: 'row_version_draft_or_actor_audit_mismatch' });
    throw new Error('successful_use_draft_integrity_failure');
  }
  await record(manifest, name, 'PASS', { versionAdvancedByOne: true, updatedByMatchesJwt: true, auditEventMatchesActor: true });
  return after;
}

async function run() {
  const target = assertTargetAndRuntime();
  const manifest = JSON.parse(await readFile(join(RUN_DIR, 'manifest.json'), 'utf8'));
  assertManifest(manifest, target);
  const prior = await readFile(RESULT_PATH).catch((e) => e?.code === 'ENOENT' ? null : Promise.reject(e));
  if (prior) throw new Error('final_test_results_already_exist_refusing_repeat');
  const stat = await lstat(RUN_DIR);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('fixture_run_directory_unsafe');

  const serverProbe = await fetch(`${LOCAL_ORIGIN}/api/stage4/plan-documents/preview`, { method: 'GET', signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (!serverProbe || serverProbe.status !== 405) throw new Error('local_server_not_ready');

  const accounts = await decryptCredentials();
  const roles = ['admin_a', 'manager_a', 'member_a', 'other_company_b', 'unaffiliated'];
  const clients = {};
  const tokens = {};
  const userIds = {};
  for (const role of roles) {
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const session = await client.auth.signInWithPassword(accounts[role]);
    if (session.error || !session.data.session?.access_token
        || session.data.user?.id !== manifest.accounts[role]?.userId) throw new Error('real_jwt_login_failed');
    clients[role] = client;
    tokens[role] = session.data.session.access_token;
    userIds[role] = session.data.user.id;
  }
  await record(manifest, 'real_auth_jwt_setup', 'PASS', { accountsVerified: roles.length });

  const ids = { a: manifest.planDocuments.a, b: manifest.planDocuments.b };
  const key = {
    a: { companyId: manifest.companies.a, strategyId: manifest.strategies.a, projectId: manifest.projects.a },
    b: { companyId: manifest.companies.b, strategyId: manifest.strategies.b, projectId: manifest.projects.b },
  };
  let a = await snapshot(clients.admin_a, ids.a);
  let b = await snapshot(clients.other_company_b, ids.b);
  for (const [k, s] of [['a', a], ['b', b]]) {
    if (s.row.company_id !== key[k].companyId || s.row.strategy_id !== key[k].strategyId
        || s.row.project_id !== key[k].projectId || s.row.status !== 'DRAFT' || s.row.started) {
      throw new Error(`fixture_plan_identity_or_state_invalid_${k}`);
    }
  }
  const initialA = structuredClone(a);
  const initialB = structuredClone(b);

  // Preview requests are serialized, limited to one call per role/company, and
  // are the only OpenAI entry points in this runner. The app allows one bounded
  // source-reference repair call per preview; the runner never retries a call.
  const previewAdmin = await preview(manifest, 'admin_real_openai_signed_preview', tokens.admin_a, key.a);
  const signedPreviewA = previewAdmin;

  // Independent no-write request cases can run even when a model preview fails.
  const fallbackDraft = a.row.ai_draft && typeof a.row.ai_draft === 'object' && !Array.isArray(a.row.ai_draft)
    ? a.row.ai_draft : { title: 'synthetic fixture' };
  const unsignedBody = { ...key.a, expectedVersion: a.row.version, draft: fallbackDraft };
  await unchangedAfter(manifest, 'unsigned_request', clients.admin_a, tokens.admin_a, key.a, ids.a,
    initialA, unsignedBody, 400, null, clients.other_company_b, ids.b, initialB);

  const requestVersion = signedPreviewA?.expectedVersion ?? a.row.version;
  const badSigBody = signedPreviewA
    ? useBody(key.a, requestVersion, { ...signedPreviewA, token: `${signedPreviewA.token}x` })
    : { ...key.a, expectedVersion: requestVersion, draft: fallbackDraft, previewToken: 'invalid.signature' };
  await unchangedAfter(manifest, 'invalid_signature', clients.admin_a, tokens.admin_a,
    key.a, ids.a, initialA, badSigBody, 409, 'PREVIEW_EXPIRED',
    clients.other_company_b, ids.b, initialB);

  if (signedPreviewA) {
    const changedDraft = { ...signedPreviewA.draft, __fixtureTamper: 'changed-after-signing' };
    await unchangedAfter(manifest, 'signed_draft_tampering', clients.admin_a, tokens.admin_a,
      key.a, ids.a, initialA,
      useBody(key.a, requestVersion, { ...signedPreviewA, draft: changedDraft }), 409,
      'PREVIEW_EXPIRED', clients.other_company_b, ids.b, initialB);
  } else {
    await record(manifest, 'signed_draft_tampering', '未実施', { reason: 'no_valid_live_signature' });
  }

  let roleDenialsAllPassed = true;
  for (const role of ['member_a', 'other_company_b', 'unaffiliated']) {
    const name = role === 'member_a' ? 'member_api_role_denied'
      : role === 'other_company_b' ? 'other_company_api_role_denied' : 'unaffiliated_api_role_denied';
    const body = {
      ...key.a,
      expectedVersion: a.row.version,
      draft: fallbackDraft,
      previewToken: signedPreviewA?.token ?? 'placeholder.invalid',
    };
    const ok = await unchangedAfter(manifest, name, clients.admin_a, tokens[role], key.a, ids.a,
      initialA, body, 403, 'DENIED', clients.other_company_b, ids.b, initialB);
    roleDenialsAllPassed &&= ok;
    if (!ok) throw new Error('unauthorized_api_request_not_denied');
  }

  let adminApplied = null;
  let actorSpoofPassed = false;
  if (previewAdmin) {
    const before = structuredClone(a);
    const spoofed = useBody(key.a, before.row.version, previewAdmin, {
      userId: userIds.other_company_b,
      actorUserId: userIds.other_company_b,
      userEdits: { __fixture_spoof: 'must_be_ignored' },
    });
    const result = await api(tokens.admin_a, '/api/stage4/plan-documents/use-draft', spoofed);
    if (result.http === 200 && result.data?.status === 'OK') {
      adminApplied = await appliedCheck(manifest, 'admin_normal_signed_replacement_and_rpc', clients.admin_a,
        ids.a, before.row, previewAdmin, userIds.admin_a);
      if (Object.hasOwn(adminApplied.row.user_edits ?? {}, '__fixture_spoof')) {
        await record(manifest, 'actor_user_id_spoof_ignored', 'FAIL', { reason: 'forged_user_edits_applied' });
        throw new Error('unexpected_untrusted_edit_applied');
      }
      await record(manifest, 'actor_user_id_spoof_ignored', 'PASS', { actualActorIsJwtUser: true, forgedUserEditsIgnored: true });
      actorSpoofPassed = true;
      a = adminApplied;
      await record(manifest, 'admin_version_audit_user_consistency', 'PASS', { version: a.row.version, actorIsAdminJwt: true });
    } else {
      const afterFailure = await snapshot(clients.admin_a, ids.a);
      if (!isDeepStrictEqual(afterFailure, before)) {
        await record(manifest, 'admin_normal_signed_replacement_and_rpc', 'FAIL', {
          reason: 'api_failed_but_synthetic_document_changed', ...apiSummary(result),
        });
        throw new Error('admin_api_failure_with_data_change');
      }
      await record(manifest, 'admin_normal_signed_replacement_and_rpc', 'FAIL', apiSummary(result));
      await record(manifest, 'admin_version_audit_user_consistency', '未実施', { reason: 'admin_replacement_not_successful' });
    }
  } else {
    for (const name of ['admin_normal_signed_replacement_and_rpc', 'admin_version_audit_user_consistency']) {
      await record(manifest, name, '未実施', { reason: 'no_valid_admin_preview' });
    }
  }

  // Admin mutation above advances A's version. Generate the manager preview
  // only after re-reading that version so its signature is current.
  a = await snapshot(clients.admin_a, ids.a);
  const previewManager = await preview(manifest, 'manager_real_openai_signed_preview', tokens.manager_a, key.a);
  let managerApplied = null;
  if (previewManager) {
    const before = structuredClone(a);
    const managerBody = useBody(key.a, previewManager.expectedVersion, previewManager, {
      userId: userIds.other_company_b,
      actorUserId: userIds.other_company_b,
      userEdits: { __fixture_spoof: 'must_be_ignored' },
    });
    const result = await api(tokens.manager_a, '/api/stage4/plan-documents/use-draft', managerBody);
    if (result.http === 200 && result.data?.status === 'OK') {
      managerApplied = await appliedCheck(manifest, 'manager_normal_signed_replacement_and_rpc', clients.admin_a,
        ids.a, before.row, previewManager, userIds.manager_a);
      if (!actorSpoofPassed) {
        if (Object.hasOwn(managerApplied.row.user_edits ?? {}, '__fixture_spoof')) {
          await record(manifest, 'actor_user_id_spoof_ignored', 'FAIL', { reason: 'forged_user_edits_applied' });
          throw new Error('unexpected_untrusted_edit_applied');
        }
        await record(manifest, 'actor_user_id_spoof_ignored', 'PASS', { actualActorIsJwtUser: true, forgedUserEditsIgnored: true });
        actorSpoofPassed = true;
      }
      a = managerApplied;
      await record(manifest, 'manager_version_audit_user_consistency', 'PASS', { version: a.row.version, actorIsManagerJwt: true });
    } else {
      const afterFailure = await snapshot(clients.admin_a, ids.a);
      if (!isDeepStrictEqual(afterFailure, before)) {
        await record(manifest, 'manager_normal_signed_replacement_and_rpc', 'FAIL', {
          reason: 'api_failed_but_synthetic_document_changed', ...apiSummary(result),
        });
        throw new Error('manager_api_failure_with_data_change');
      }
      await record(manifest, 'manager_normal_signed_replacement_and_rpc', 'FAIL', apiSummary(result));
      await record(manifest, 'manager_version_audit_user_consistency', '未実施', { reason: 'manager_replacement_not_successful' });
    }
  } else {
    await record(manifest, 'manager_normal_signed_replacement_and_rpc', '未実施', { reason: 'no_valid_manager_preview' });
    await record(manifest, 'manager_version_audit_user_consistency', '未実施', { reason: 'manager_replacement_not_successful' });
  }

  const rpcSuccessObserved = Boolean(adminApplied || managerApplied);
  await record(manifest, 'new_verified_rpc_success_via_api', rpcSuccessObserved ? 'PASS' : '未実施', {
    ...(rpcSuccessObserved ? { persistedReplacementObserved: true } : { reason: 'no_successful_signed_api_replacement' }),
  });
  if (!actorSpoofPassed) await record(manifest, 'actor_user_id_spoof_ignored', '未実施', { reason: 'no_successful_signed_replacement' });

  const stalePreview = previewAdmin ?? previewManager;
  const afterSuccessVersion = (await snapshot(clients.admin_a, ids.a)).row.version;
  if (stalePreview && afterSuccessVersion > stalePreview.expectedVersion) {
    const beforeStale = await snapshot(clients.admin_a, ids.a);
    const oldVersion = await api(tokens.admin_a, '/api/stage4/plan-documents/use-draft',
      useBody(key.a, stalePreview.expectedVersion, stalePreview));
    const afterOldVersion = await snapshot(clients.admin_a, ids.a);
    const oldVersionUnchanged = isDeepStrictEqual(afterOldVersion, beforeStale);
    const latestExpected = beforeStale.row.version;
    const staleSignatureLatestExpected = await api(tokens.admin_a, '/api/stage4/plan-documents/use-draft',
      useBody(key.a, latestExpected, stalePreview));
    const afterLatestExpected = await snapshot(clients.admin_a, ids.a);
    const latestExpectedUnchanged = isDeepStrictEqual(afterLatestExpected, beforeStale);
    if (oldVersion.http === 409 && oldVersion.data?.status === 'CONFLICT' && oldVersionUnchanged) {
      await record(manifest, 'stale_version_conflict', 'PASS', { stateUnchanged: true });
    } else {
      await record(manifest, 'stale_version_conflict', 'FAIL', { ...apiSummary(oldVersion), stateUnchanged: oldVersionUnchanged });
      if (!oldVersionUnchanged) throw new Error('stale_version_changed_fixture');
    }
    const reboundRejected = staleSignatureLatestExpected.http === 409
      && staleSignatureLatestExpected.data?.status === 'PREVIEW_EXPIRED' && latestExpectedUnchanged;
    await record(manifest, 'old_signature_latest_expected_version_rejected', reboundRejected ? 'PASS' : 'FAIL', {
      stateUnchanged: latestExpectedUnchanged, ...apiSummary(staleSignatureLatestExpected),
    });
    if (!latestExpectedUnchanged) throw new Error('rebound_signature_changed_fixture');
    const legacyToken = legacyVersionlessToken(process.env.STAGE4_PREVIEW_SECRET, key.a, stalePreview.draft);
    const legacyResponse = await api(tokens.admin_a, '/api/stage4/plan-documents/use-draft', {
      ...key.a, expectedVersion: latestExpected, draft: stalePreview.draft, previewToken: legacyToken,
    });
    const afterLegacy = await snapshot(clients.admin_a, ids.a);
    const legacyUnchanged = isDeepStrictEqual(afterLegacy, beforeStale);
    const legacyRejected = legacyResponse.http === 409
      && legacyResponse.data?.status === 'PREVIEW_EXPIRED' && legacyUnchanged;
    await record(manifest, 'legacy_versionless_token_rejected', legacyRejected ? 'PASS' : 'FAIL', {
      stateUnchanged: legacyUnchanged, ...apiSummary(legacyResponse),
    });
    if (!legacyUnchanged) throw new Error('legacy_token_changed_fixture');
  } else {
    await record(manifest, 'stale_version_conflict', '未実施', { reason: 'requires_a_successful_signed_replacement' });
    await record(manifest, 'old_signature_latest_expected_version_rejected', '未実施', { reason: 'requires_a_successful_signed_replacement' });
    await record(manifest, 'legacy_versionless_token_rejected', '未実施', { reason: 'requires_a_valid_preview_and_successful_replacement' });
  }

  let racePassed = false;
  const previewB = await preview(manifest, 'company_b_real_openai_signed_preview_for_race', tokens.other_company_b, key.b);
  if (previewB) {
    const before = structuredClone(b);
    const expectedVersion = before.row.version;
    const body = useBody(key.b, expectedVersion, previewB);
    const race = await Promise.all([
      api(tokens.other_company_b, '/api/stage4/plan-documents/use-draft', body),
      api(tokens.other_company_b, '/api/stage4/plan-documents/use-draft', body),
    ]);
    const successes = race.filter((r) => r.http === 200 && r.data?.status === 'OK');
    const conflicts = race.filter((r) => r.http === 409 && r.data?.status === 'CONFLICT');
    const after = await snapshot(clients.other_company_b, ids.b);
    const event = after.events.filter((x) => x.action === 'DRAFT_REPLACED'
      && x.version === expectedVersion + 1 && x.actor_user_id === userIds.other_company_b);
    racePassed = successes.length === 1 && conflicts.length === 1
      && after.row.version === expectedVersion + 1 && after.row.updated_by === userIds.other_company_b
      && isDeepStrictEqual(after.row.ai_draft, previewB.draft) && event.length === 1;
    await record(manifest, 'same_version_concurrent_update', racePassed ? 'PASS' : 'FAIL', {
      successResponses: successes.length, conflictResponses: conflicts.length,
      stateAdvancedExactlyOnce: after.row.version === expectedVersion + 1,
      auditMatchesActor: event.length === 1,
    });
    if (!racePassed && (after.row.version !== expectedVersion || !isDeepStrictEqual(after, before))) {
      throw new Error('concurrency_test_unexpected_data_state');
    }
  } else await record(manifest, 'same_version_concurrent_update', '未実施', { reason: 'no_valid_company_b_preview' });

  const finalA = await snapshot(clients.admin_a, ids.a);
  const finalB = await snapshot(clients.other_company_b, ids.b);
  const rejectedNoChange = RESULT.filter((x) => [
    'unsigned_request', 'invalid_signature', 'signed_draft_tampering', 'member_api_role_denied',
    'other_company_api_role_denied', 'unaffiliated_api_role_denied', 'stale_version_conflict',
    'old_signature_latest_expected_version_rejected', 'legacy_versionless_token_rejected',
  ].includes(x.test) && x.result !== '未実施');
  const noChangeConfirmed = rejectedNoChange.length > 0
    && rejectedNoChange.every((x) => x.stateUnchanged === true);
  await record(manifest, 'rejected_requests_and_fixture_integrity', noChangeConfirmed ? 'PASS' : 'FAIL', {
    rejectedCasesWithStateConfirmation: rejectedNoChange.filter((x) => x.result === 'PASS').length,
    companyAIntegrityRead: finalA.row.company_id === key.a.companyId && finalA.row.strategy_id === key.a.strategyId,
    companyBIntegrityRead: finalB.row.company_id === key.b.companyId && finalB.row.strategy_id === key.b.strategyId,
    roleDenialsAllPassed,
  });
}

try {
  await run();
} catch (error) {
  const manifest = await readFile(join(RUN_DIR, 'manifest.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (manifest) await record(manifest, 'runner_stop', 'FAIL', {
    reason: String(error?.message ?? 'unexpected_error').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100),
  }).catch(() => {});
  console.error('[STOP] Live tests stopped. No retry was attempted; inspect the private result record.');
  process.exitCode = 1;
}
