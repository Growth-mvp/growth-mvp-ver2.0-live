import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.COMPANY_KNOWLEDGE_TEST_URL || 'http://127.0.0.1:3000';
const outputDir = process.env.COMPANY_KNOWLEDGE_SCREENSHOT_DIR || '/workspace/company-knowledge-pr98-screenshots';
fs.mkdirSync(outputDir, { recursive: true });
const companyId = '11111111-1111-4111-8111-111111111111';
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ref = 'aaaaaaaaaaaaaaaaaaaa';
const user = { id: userId, email: 'admin@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z', factors: [] };
const session = { access_token: 'fixture-access-token', refresh_token: 'fixture-refresh-token', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user, factors: [{ id: 'fixture-totp', factor_type: 'totp', status: 'verified' }] };
let nextItem = 1;
let failNextApproval = false;

function draftFor(filename) {
  const isSurvey = filename.includes('アンケート');
  const isEvaluation = filename.includes('評価');
  const kind = isSurvey ? 'survey_summary' : isEvaluation ? 'evaluation_criteria' : 'action_guidelines';
  return {
    kind,
    title: isSurvey ? '社員意識調査 2026' : isEvaluation ? '人事評価基準 2026' : '中期経営方針 2026',
    summary: isSurvey
      ? '・Q1平均は4.12、肯定率は84%です。\n・Q2平均は2.68、肯定率は28%です。\n・Q3平均は2.64、肯定率は24%です。'
      : isEvaluation
        ? '・顧客課題の理解を評価します。\n・部門横断の連携を評価します。\n・目標達成度と改善行動を評価します。'
        : '・新規事業を成長の柱にします。\n・中期売上目標を前年比10%成長とします。\n・部門横断の連携を強化します。',
    effectiveFrom: null, effectiveUntil: null, targetJobTitles: isEvaluation ? ['経営企画'] : [], targetGrades: [],
    surveyName: isSurvey ? '社員意識調査 2026' : null, surveyPeriodFrom: null, surveyPeriodUntil: null,
    surveyQuestions: isSurvey ? ['Q1','Q2','Q3','Q4'] : [], targetPopulation: null, usageScope: null,
    populationCount: isSurvey ? 30 : null, responseCount: isSurvey ? 25 : null,
    surveyMetrics: isSurvey ? { dataRowCount: 25, numericQuestions: [
      { question: 'Q1', count: 25, mean: 4.12, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 1, '2': 1, '3': 2, '4': 8, '5': 13 }, suggestedDirection: 'higher_positive', direction: 'higher_positive', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null },
      { question: 'Q2', count: 25, mean: 2.68, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 8, '2': 5, '3': 5, '4': 4, '5': 3 }, suggestedDirection: 'higher_positive', direction: 'higher_positive', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null },
      { question: 'Q3', count: 25, mean: 2.64, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 7, '2': 6, '3': 6, '4': 4, '5': 2 }, suggestedDirection: 'unknown', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null },
    ], freeTextQuestions: [{ question: 'Q4', validAnswers: 25, withheld: false, themes: [{ theme: '部門間連携', count: 12, percentage: 48 }], unclassifiedCount: 3 }] } : undefined,
    sections: [{ heading: isSurvey ? '設問別集計' : '重点施策', content: '確認済みの資料記載に基づく要点です。', sourceRef: isSurvey ? 'CSV' : 'p.2' }],
    chunks: isSurvey
      ? [{ heading: 'Q1 集計', content: 'Q1 有効回答25件、平均4.12。', sourceRef: 'survey:numeric:0' }, { heading: '一般化テーマ', content: '部門間連携の改善 12/25件。', sourceRef: 'survey:free:0' }]
      : [{ heading: isEvaluation ? '評価項目と配点' : '重点施策と目標', content: isEvaluation ? '顧客課題の理解と部門横断連携を評価する。' : '新規事業売上を前年比10%成長させる。', sourceRef: isEvaluation ? 'Word本文' : 'p.2' }],
    sourceLabel: filename, warnings: [], detectedRows: isSurvey ? 25 : null,
  };
}

async function waitForServer() {
  for (let i = 0; i < 120; i += 1) {
    try { const response = await fetch(baseUrl); if (response.status < 500) return; } catch { /* wait */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Local Next.js app did not become ready.');
}

await waitForServer();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
await context.addInitScript(({ refValue, sessionValue, company, userValue }) => {
  document.cookie = `company_id=${company}; Path=/; SameSite=Lax`;
  localStorage.setItem(`sb-${refValue}-auth-token`, JSON.stringify(sessionValue));
  localStorage.setItem('growth.personalProfile.intro.v1:' + userValue.id + ':' + company, 'done');
  localStorage.setItem('user-storage', JSON.stringify({ state: { user: { id: userValue.id, email: userValue.email, role: 'admin', name: 'テスト管理者' }, companyId: company, departmentId: null, role: 'admin', isLoggedIn: true, membershipLoaded: true, isAdmin: true, isManager: true, isMember: true, membershipVerified: true }, version: 6 }));
}, { refValue: ref, sessionValue: session, company: companyId, userValue: user });

await context.route('**/auth/v1/user*', (route) => route.fulfill({ json: { ...user } }));
await context.route('**/auth/v1/settings*', (route) => route.fulfill({ json: { disable_signup: true } }));
await context.route('**/rest/v1/**', (route) => {
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('/company_members')) {
    const row = { company_id: companyId, user_id: userId, role: 'admin', department_id: null, created_at: '2026-01-01T00:00:00Z' };
    if (url.searchParams.get('role') === 'eq.admin') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([row]) });
  }
  return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
});
await context.route('**/rest/v1/company_members*', async (route) => {
  console.log('[membership route matched]');
  const row = { company_id: companyId, user_id: userId, role: 'admin', department_id: null, created_at: '2026-01-01T00:00:00Z' };
  const accept = route.request().headers().accept || '';
  console.log('[mock company membership]', route.request().url(), accept);
  console.log('[mock company row]', JSON.stringify([row]));
  const rows = route.request().url().includes('role=eq.admin') ? [] : [row];
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
});
await context.route('**/api/**', async (route) => {
  const req = route.request(); const url = new URL(req.url()); const pathname = url.pathname;
  if (pathname === '/api/admin/company-knowledge/members') return route.fulfill({ json: { members: [] } });
  if (pathname === '/api/invites/complete') return route.fulfill({ status: 404, json: { error: 'invite_not_found' } });
  if (pathname === '/api/invites/handoff') return route.fulfill({ status: 404, json: { error: 'invite_not_found' } });
  if (pathname === '/api/invites/info') return route.fulfill({ status: 404, json: { error: 'invite_not_found' } });
  if (pathname === '/api/admin/company-knowledge' && req.method() === 'GET') return route.fulfill({ json: { items: [] } });
  if (pathname === '/api/admin/company-knowledge/import' && req.method() === 'POST') {
    const data = req.postData() || '';
    const filename = /filename="([^"]+)"/u.exec(data)?.[1] || '架空資料.pdf';
    return route.fulfill({ json: { status: 'review', draft: draftFor(filename) } });
  }
  if (pathname === '/api/admin/company-knowledge' && req.method() === 'POST') {
    const id = `cccccccc-cccc-4ccc-8ccc-${String(nextItem++).padStart(12, '0')}`;
    return route.fulfill({ status: 201, json: { item: { id, approval_status: 'draft', content_version: 1 }, heldChunkCount: 0 } });
  }
  if (/^\/api\/admin\/company-knowledge\/[0-9a-f-]+$/iu.test(pathname) && req.method() === 'PATCH') {
    const body = req.postDataJSON();
    if (body?.action === 'approve' && failNextApproval) { failNextApproval = false; return route.fulfill({ status: 409, json: { error: 'content_version_conflict' } }); }
    return route.fulfill({ json: { ok: true, contentVersion: 1, heldChunkCount: 0 } });
  }
  return route.fulfill({ json: {} });
});

const page = await context.newPage();
await page.addInitScript(() => { window.__E2E_MOCKS__ = true; });
page.on('pageerror', (error) => console.error('[browser page error]', error.stack || error.message));
page.on('request', (request) => { if (request.url().includes('supabase') || request.url().includes('/api/')) console.log('[browser request]', request.method(), request.url()); });
await page.goto(`${baseUrl}/admin/company-knowledge`, { waitUntil: 'networkidle' });
try { await page.getByRole('heading', { name: '会社ナレッジ管理' }).waitFor({ timeout: 12_000 }); }
catch (error) { console.error('[browser url]', page.url()); console.error('[browser body]', (await page.locator('body').innerText().catch(() => '')).slice(0, 3000)); await page.screenshot({ path: path.join(outputDir, 'debug-initialization.png'), fullPage: true }); throw error; }
await page.locator('aside').getByText('AI経営コンサルタント', { exact: false }).first().waitFor({ timeout: 30_000 }).catch(() => {});

async function capture(name) {
  const pathName = path.join(outputDir, `${name}.png`);
  await page.screenshot({ path: pathName, fullPage: true });
  console.log(`SCREENSHOT ${pathName}`);
}

await capture('01-before-import');
const input = page.locator('input[type=file][accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt"]');
await input.setInputFiles([
  { name: '経営方針.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture') },
  { name: '人事評価基準.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK-fixture') },
  { name: '社員アンケート.csv', mimeType: 'text/csv', buffer: Buffer.from('設問,平均値\nQ1,4.12') },
]);
await page.getByRole('heading', { name: '登録前の一覧' }).waitFor({ timeout: 30_000 });
await page.getByText('登録可能', { exact: true }).first().waitFor({ timeout: 20_000 });
await capture('02-batch-analysis-list');

await page.getByRole('button', { name: '詳細を確認・編集', exact: true }).first().click();
await page.getByRole('dialog').waitFor();
await capture('03-policy-registration');
await page.getByRole('button', { name: 'キャンセル' }).click();
await page.getByRole('button', { name: '詳細を確認・編集', exact: true }).nth(2).click();
await page.getByRole('dialog').waitFor();
await capture('04-survey-registration');
await page.getByRole('button', { name: 'キャンセル' }).click();

await page.getByRole('button', { name: '安全に解析できた資料を一括登録' }).click();
await page.getByText('登録済み', { exact: true }).nth(2).waitFor({ timeout: 30_000 });
await capture('05-batch-registration-complete');

await input.setInputFiles([{ name: '経営方針-エラー検証.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-fixture') }]);
await page.getByRole('heading', { name: '登録前の一覧' }).waitFor();
await page.getByRole('button', { name: '詳細を確認・編集', exact: true }).first().click();
await page.getByRole('dialog').waitFor();
failNextApproval = true;
await page.getByRole('button', { name: '登録する' }).click();
await page.getByText('下書きは保存済みですが、内容が更新されているか詳細未確認です。内容を確認して再試行してください。', { exact: true }).first().waitFor({ timeout: 20_000 });
await capture('06-registration-error');

await browser.close();
