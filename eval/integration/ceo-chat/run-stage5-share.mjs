/* STAGE5：協力依頼の共有（実行画面 → progress_logs → トップの「最近動きのあったプロジェクト」）を、隔離DBで確かめる（評価専用）。
 * 下書きの時点では投稿0件。「社内に共有する」の後にだけ1件保存され、保存本文は依頼文だけ。
 * AIの応答は固定。外部への通信は止めて記録する。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage5-share.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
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
const externalRequests = [];
const HELP = '社内の協力依頼（検証）';
const MEMO = '会議メモ：顧客の声を集めた（共有の検証）';
const PROJECT = '既存顧客の保守契約更新';

const meetingSection = (page) => page.locator('section[aria-label="プロジェクトミーティング"]');
const sendChat = async (page, text) => {
  await page.locator('textarea').last().fill(text);
  await page.locator('textarea').last().press('Enter');
  await sleep(900);
};
const shareBox = (page) => page.locator('textarea[placeholder="協力してほしいことを書いてください"]').first();
const clickIn = (page, scope, name) => scope.getByRole('button', { name }).first().dispatchEvent('click');
const clickByLabel = (page, name) => page.evaluate((n) => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === n);
  b?.scrollIntoView({ block: 'center' });
  b?.click();
  return !!b;
}, name);

async function count(env, where = '') {
  const rows = await env.sql(`select count(*)::int as n from progress_logs ${where}`);
  return Number(rows[0].n);
}

const { server, state, port } = await startServer(0, { planApi: true, meetings: true, started: true });
const BASE = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(BASE)) return route.continue();
  externalRequests.push(url);
  return route.abort();
});
const page = await context.newPage();
page.on('dialog', (d) => d.accept());
const consoleLog = [];
page.on('console', (m) => { if (/STAGE5|save|error|Error|OKR|progress/i.test(m.text())) consoleLog.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
const env = state.plan.env;

await page.goto(`${BASE}/exec?path=/execution`);
await sleep(5000);
await page.evaluate((n) => {
  const els = Array.from(document.querySelectorAll('button,[role=button]'));
  const el = els.find((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').includes(n));
  el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}, PROJECT);
await sleep(2000);
await meetingSection(page).getByRole('button', { name: '議事録を作る' }).waitFor({ state: 'visible', timeout: 10000 });
await sleep(1200);
await sendChat(page, MEMO);
await sendChat(page, '今日の議事録を作って');
await waitFor(async () => (await meetingSection(page).locator('textarea').nth(1).inputValue()).includes('会議メモを反映'), 10000);

check('1', '協力依頼を下書きした時点では、progress_logs の投稿が0件', (await count(env)) === 0);
await clickIn(page, meetingSection(page), '協力依頼を共有欄に下書き');
const drafted = await waitFor(async () => {
  const v = await shareBox(page).inputValue().catch(() => '');
  return v.includes(HELP);
}, 8000);
const shareDraft = drafted ? await shareBox(page).inputValue() : '';
check('1', '協力依頼が共有欄に下書きされる（投稿はまだ保存されない）', drafted && (await count(env)) === 0, `下書き=${shareDraft.slice(0, 40)} 投稿数=${await count(env)}`);

await clickByLabel(page, '社内に共有する');
const posted = await waitFor(async () => (await count(env)) === 1, 10000);
const notices = await page.evaluate(() => (document.body.innerText.split('\n').filter((l) => /❌|✅|⚠/.test(l)).join(' | ')));
check('1', '「社内に共有する」を押すと、progress_logs に1件保存される', posted, `件数=${await count(env)} 通知=${notices.slice(0, 120)} ログ=${consoleLog.slice(-4).join(' || ')}`);

const rows = await env.sql('select content, okr_id, company_id, user_id from progress_logs');
const content = String(rows[0]?.content ?? '');
const body = content.replace(/^__META__:[^\n]*\n?/, '').trim();
check('1', '保存本文は依頼文のみ（内部の付帯情報を除く。議事録全文・元メモを含まない）', body === HELP, `本文=${body.slice(0, 80)} 付帯情報=${content.split('\n')[0].slice(0, 40)}…`);
check('1', '保存本文に、元メモ・議事録の内容が入っていない', !content.includes('顧客の声') && !content.includes('会議メモを反映') && !content.includes('決定（検証）'), content.slice(0, 80));

const home = await context.newPage();
const homeLog = [];
home.on('console', (m) => { if (/ExecutionPanel|execution|error|Error/i.test(m.text())) homeLog.push(m.text().slice(0, 200)); });
home.on('response', (r) => { if (r.url().includes('execution-summary')) homeLog.push(`RES ${r.status()} ${r.url().replace(BASE, '').slice(0, 120)}`); });
home.on('pageerror', (e) => externalRequests.push(`home pageerror: ${String(e.message).slice(0, 160)}`));
await home.goto(`${BASE}/home`);
await sleep(4000);
const homeText = await home.evaluate(() => document.body.innerText);
const okrDump = JSON.stringify(await env.sql('select id, department_id, project_id, company_id, is_deleted from okrs'));
const sumDump = await (await fetch(`${BASE}/api/stage5/execution-summary?companyId=00000000-0000-4000-8000-00000000c0de`, { headers: { authorization: 'Bearer test:00000000-0000-4000-8000-00000000a11c' } })).text();
const sumItem = JSON.stringify(JSON.parse(sumDump).data?.recentProjectUpdates?.[0] ?? null);
const homeSection = homeText.slice(homeText.indexOf('最近動きのあったプロジェクト'), homeText.indexOf('最近動きのあったプロジェクト') + 260).replace(/\n/g, ' / ');
check('1', 'トップの「最近動きのあったプロジェクト」に、同じ投稿が表示される', homeText.includes(HELP), `画面=${homeSection.slice(0, 140)} トップ側=${homeLog.slice(-4).join(' || ')}`);

/* 項目2：Aの生成を保留 → Bへ切替 → Bの下書きを保存 → Aの成功応答 → 再読込でBの下書きがそのまま、Aは混入しない */
await page.close();
await browser.close();
server.close();

const pass = results.filter((r) => r.pass).length;
const lines = [
  '# STAGE5：協力依頼の共有（実行画面・隔離DB・トップ画面）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は固定。共有の保存（progress_logs）と集計（execution-summary）は、基準スキーマの定義を流用した隔離DB（PGlite）で動かす。外部への通信は止めて記録する。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
  `- 外部への通信: ${externalRequests.length}件${externalRequests.length ? '（' + externalRequests.slice(0, 3).join(' / ') + '）' : ''}`,
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage5-share-summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
process.exit(pass === results.length && externalRequests.length === 0 ? 0 : 1);
