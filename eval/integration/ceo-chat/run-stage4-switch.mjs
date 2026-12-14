/* STAGE4：表示中の施策のKPI変更（実画面・隔離DB）。
 * 施策A（既存の保守契約更新）にKPIを2件、施策B（新規顧客開拓）に同名のKPIを1件置く。
 * 1) Aで「このKPI」と指示すると、KPI名を聞き返す（変更案は出さない）
 * 2) Aで「KPI『名前』の目標を…」と指示すると、Aの変更案が出る
 * 3) Bへ切り替えてから、Aの旧案を承認しても保存されない
 * 4) Bへ切り替えて「このKPI」と指示すると、KPIが1件のBの変更案が出て、承認でBにだけ保存される
 * 5) STAGE2の画面（表示中の施策なし）では、KPIの指示も従来どおりSTAGE2の目標入力になる
 * AI応答は台本（固定）。外部への通信は止めて記録する。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage4-switch.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0, { planApi: true, twoProjects: true });
const BASE = `http://127.0.0.1:${port}`;
const COMPANY_ID = '00000000-0000-4000-8000-00000000c0de';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000057a1';
const MANAGER_ID = '00000000-0000-4000-8000-00000000d00d';
const externalRequests = [];
const results = [];
const check = (scenario, name, pass, detail = '') => results.push({ scenario, name, pass: !!pass, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000, step = 150) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}

const env = state.plan.env;
const A = state.plan.projectId;
const B = state.plan.notStartedProjectId;
const dept = state.plan.storeDepartments[0];
const view = (projectId) => ({
  companyId: COMPANY_ID,
  strategyId: STRATEGY_ID,
  departmentId: dept.id,
  departmentName: dept.name,
  projectId,
  projectTitle: dept.projects.find((p) => p.id === projectId).title,
});
const planRow = async (projectId) => (await env.planRows()).find((r) => r.project_id === projectId);
const editsOf = async (projectId) => ((await planRow(projectId))?.user_edits ?? {});
const KPI_KEY = 'kpi:A1:target';

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(BASE)) return route.continue();
  externalRequests.push(url);
  return route.abort();
});

async function freshPage(pathQuery = '/okr?path=/okr') {
  const page = await context.newPage();
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}${pathQuery}&uid=${MANAGER_ID}&role=manager`);
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  return page;
}
async function viewTo(page, projectId) {
  await page.evaluate((v) => window.__harnessSetViewed(v), view(projectId));
  await sleep(400);
}
async function send(page, text) {
  await page.locator('textarea').first().fill(text);
  await page.locator('textarea').first().press('Enter');
  await sleep(1500);
  await waitFor(async () => !(await page.locator('textarea').first().isDisabled()), 8000, 200);
  await sleep(600);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const approveButtons = (page) => page.getByRole('button', { name: '承認して保存' });
const afterLast = (text, marker) => {
  const i = text.lastIndexOf(marker);
  return i < 0 ? '' : text.slice(i);
};

/* 1) Aで「このKPI」は、KPIが2件あるので、名前を聞き返す。変更案は出さない */
{
  const S = 'このKPI';
  const page = await freshPage();
  await viewTo(page, A);
  const marker = 'このKPIの目標を10件に変えて';
  await send(page, marker);
  const after = afterLast(await bodyText(page), marker);
  check(S, 'KPIが2件のとき、「このKPI」はKPI名を聞き返す（候補を示す）', after.includes('どのKPI') && after.includes('更新案内の送付件数') && after.includes('解約防止の件数'), after.slice(0, 200).replace(/\s+/g, ' '));
  check(S, 'KPI名を聞き返すだけで、承認カードは出ない', (await approveButtons(page).count()) === 0);
  check(S, '聞き返しの間は、計画は変わらない', !(KPI_KEY in (await editsOf(A))));
  await page.close();
}

/* 2) Aで、KPI名を指定すると、表示中の施策（A）の変更案が出る */
let oldProposalPage = null;
{
  const S = 'KPI名';
  oldProposalPage = await freshPage();
  await viewTo(oldProposalPage, A);
  const marker = 'KPI『更新案内の送付件数』の目標を10件に変えて';
  await send(oldProposalPage, marker);
  const shown = await waitFor(async () => (await approveButtons(oldProposalPage).count()) > 0, 8000);
  const after = afterLast(await bodyText(oldProposalPage), marker);
  check(S, 'KPI名を指定すると、表示中の施策Aの変更案が出る（100→10）', shown && after.includes('更新案内の送付件数') && after.includes('10'), shown ? '' : after.slice(0, 200).replace(/\s+/g, ' '));
  check(S, '変更案の段階では、まだ保存されていない', !(KPI_KEY in (await editsOf(A))));
}

/* 3) Bへ切り替えてから、Aの旧案を承認しても保存されない */
{
  const S = '旧案';
  const page = oldProposalPage;
  await viewTo(page, B);
  await sleep(800);
  const remains = (await approveButtons(page).count()) > 0;
  check(S, 'Bへ切り替えた後も、Aの旧案のカードは残る（承認すると破棄される）', remains);
  if (remains) await approveButtons(page).first().click();
  const discarded = await waitFor(async () => /切り替わ/.test(await bodyText(page)), 6000);
  const msg = discarded ? afterLast(await bodyText(page), '切り替わ') : '';
  check(S, '切り替わりを理由に、旧案は破棄され、保存していないと示される', discarded && /破棄/.test(msg), msg.slice(0, 120));
  await sleep(800);
  check(S, 'Aの計画書は変わらない（旧案は保存されない）', !(KPI_KEY in (await editsOf(A))), JSON.stringify(await editsOf(A)));
  check(S, 'Bの計画書も変わらない', !(KPI_KEY in (await editsOf(B))), JSON.stringify(await editsOf(B)));
  await page.close();
}

/* 4) Bへ切り替えて「このKPI」と指示すると、Bの変更案（KPIが1件）が出て、承認でBにだけ保存される */
{
  const S = 'B';
  const page = await freshPage();
  await viewTo(page, B);
  const marker = 'このKPIの目標を10件に変えて';
  await send(page, marker);
  const shown = await waitFor(async () => (await approveButtons(page).count()) > 0, 8000);
  const after = afterLast(await bodyText(page), marker);
  check(S, 'Bへ切り替えて「このKPI」と指示すると、Bの変更案（KPIが1件、50→10）が出る', shown && after.includes('更新案内の送付件数') && after.includes('50'), shown ? '' : after.slice(0, 200).replace(/\s+/g, ' '));
  if (shown) await approveButtons(page).last().click();
  const saved = shown && (await waitFor(async () => (await bodyText(page)).includes('保存しました'), 8000));
  await sleep(800);
  check(S, '承認すると、Bの実行計画書に保存されたと表示される', saved, saved ? '' : (await bodyText(page)).slice(-160).replace(/\s+/g, ' '));
  const edB = await editsOf(B);
  const edA = await editsOf(A);
  check(S, 'Bの計画書のKPI目標が10になる', Number(edB[KPI_KEY]) === 10, JSON.stringify(edB));
  check(S, 'Aの計画書は変わらない（Bの承認はAに影響しない）', !(KPI_KEY in edA), JSON.stringify(edA));
  await page.close();
}

/* 5) STAGE2の画面（表示中の施策なし）では、KPIの指示もSTAGE2の目標入力として扱う */
{
  const S = 'STAGE2';
  const page = await freshPage('/stage2?path=/stage2');
  const marker = 'KPI『更新案内の送付件数』の目標を10件に変更して';
  await send(page, marker);
  const after = afterLast(await bodyText(page), marker);
  check(S, 'STAGE2の画面では、KPIの指示はSTAGE2の目標入力の応答になる（STAGE4の変更案は出ない）', after.includes('目標') && (await approveButtons(page).count()) === 0, after.slice(0, 200).replace(/\s+/g, ' '));
  check(S, 'STAGE2の画面で、STAGE4の計画は変わらない', !(KPI_KEY in (await editsOf(A))));
  await page.close();
}

const externalCount = externalRequests.length;
check('全体', '外部への通信がない（あれば失敗）', externalCount === 0, externalRequests.slice(0, 5).join(' / '));
const pass = results.filter((r) => r.pass).length;
const lines = [
  '# STAGE4：表示中の施策のKPI変更（隔離ハーネス・実画面）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は台本（固定）。計画書は隔離DB（PGlite）で、架空の企業・利用者のもの。表示中の施策は、OKR画面が公開する表示中の施策と同じ登録を、検証用の窓口から行う。外部への通信は止めて記録する。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage4-switch-summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
await browser.close();
server.close();
process.exit(pass === results.length ? 0 : 1);
