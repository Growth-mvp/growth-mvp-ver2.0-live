/* STAGE5：議事録の画面と議事録APIを、実行画面（exec.html）で確かめる（評価専用）。
 * 隔離DB（PGlite）と議事録API（route.ts）につないだ検証サーバーに対して、実際の画面を操作する。
 * AIの生成応答は固定データ（生成の保留は検証サーバーから制御）。外部への通信は止めて記録する。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage5-meetings.mjs */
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

async function openExec(twoProjects) {
  const { server, state, port } = await startServer(0, { planApi: true, meetings: true, twoProjects });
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
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}/exec?path=/execution`);
  await sleep(5000);
  const close = async () => { await browser.close(); server.close(); };
  return { page, BASE, state, close };
}

const sendChat = async (page, text) => {
  await page.locator('textarea').last().fill(text);
  await page.locator('textarea').last().press('Enter');
  await sleep(900);
};
const meetingSection = (page) => page.locator('section[aria-label="プロジェクトミーティング"]');
const field = (page, label) => meetingSection(page).locator('label').filter({ hasText: label }).first().locator('textarea').first();
const valueOf = async (page, label) => (await field(page, label).inputValue().catch(() => ''));
const selectProject = async (page, name) => {
  await page.locator('[role=button][aria-label*="' + name + '"]').first().dispatchEvent('click');
  await sleep(1500);
};
const openMeeting = async (page) => {
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim() === '会議メモを開く');
    b?.scrollIntoView({ block: 'center' });
    b?.click();
  });
  await sleep(1200);
};

/* ===== 場面1：会議メモ3回 → 「今日の議事録を作って」→ 3回分の議事録案が編集欄に入る ===== */
{
  const S = '議事録';
  const { page, BASE, close } = await openExec(false);
  await selectProject(page, '既存顧客の保守契約更新');
  await openMeeting(page);
  check(S, '「会議メモを開く」で、議事録の入力欄が開く', (await page.getByRole('button', { name: '議事録を作る' }).count()) > 0);
  const memos = ['会議メモ：1回目 顧客の声を集めた', '会議メモ：2回目 更新率の課題を確認', '会議メモ：3回目 来月の打ち手を決めた'];
  for (const m of memos) await sendChat(page, m);
  const memoText = await valueOf(page, '会議メモ');
  check(S, 'チャットの会議メモ3回が、会議メモの欄に順に追記される', memos.every((m) => memoText.includes(m.replace('会議メモ：', ''))), memoText.replace(/\n/g, ' / ').slice(0, 200));
  await sendChat(page, '今日の議事録を作って');
  const generated = await waitFor(async () => (await valueOf(page, '進捗・課題')).includes('メモを反映（3行）'), 10000);
  const progress = await valueOf(page, '進捗・課題');
  check(S, '「今日の議事録を作って」で、議事録案が編集欄に入る', generated, progress.slice(0, 160));
  const requests = await (await fetch(`${BASE}/__generate-requests`)).json();
  const sent = requests.at(-1)?.notes ?? '';
  check(S, '生成には、3回分の会議メモがすべて渡る', memos.every((m) => sent.includes(m.replace('会議メモ：', ''))), sent.replace(/\n/g, ' / ').slice(0, 200));
  await close();
}

/* ===== 場面2：Aの生成を保留 → Bへ切替 → Aの成功応答 → Bに混入しない ===== */
{
  const S = '施策切替';
  const { page, BASE, state, close } = await openExec(true);
  await selectProject(page, '既存顧客の保守契約更新');
  await openMeeting(page);
  await sendChat(page, '会議メモ：Aの施策の会議内容（検証）');
  await fetch(`${BASE}/__gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hold: true }) });
  await sendChat(page, '今日の議事録を作って');
  const arrived = await waitFor(async () => (await (await fetch(`${BASE}/__generate-requests`)).json()).length > 0, 8000);
  check(S, 'Aの生成リクエストが届き、応答は保留されている', arrived);
  await selectProject(page, '新規顧客開拓');
  const headingB = await page.evaluate(() => Array.from(document.querySelectorAll('h3')).map((h) => h.textContent).join('|'));
  check(S, '施策Bの詳細に切り替わっている', headingB.includes('新規顧客開拓'), headingB.slice(0, 120));
  await openMeeting(page);
  const bMemoBefore = await valueOf(page, '会議メモ');
  check(S, 'Bへ切り替えた直後、Bの会議メモは空（Aのメモが入っていない）', bMemoBefore === '', bMemoBefore.slice(0, 80));
  await fetch(`${BASE}/__gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ release: true }) });
  await sleep(2500);
  const bProgress = await valueOf(page, '進捗・課題');
  const bDecisions = await valueOf(page, '決定事項');
  const bMemo = await valueOf(page, '会議メモ');
  check(S, 'Aの成功応答の後も、Bの入力欄にAの議事録案が入らない', !bProgress.includes('Aの施策') && !bProgress.includes('メモを反映') && bDecisions === '' && bMemo === '', `進捗=${bProgress.slice(0, 60)}`);
  const bRows = await state.plan.env.sql('select count(*)::int as n from stage5_project_meetings where department_id is not null and notes like $1', ['%Aの施策%']);
  check(S, '保存データ（議事録の表）に、Aの内容が保存されていない', Number(bRows[0].n) === 0, `行数=${bRows[0].n}`);
  await close();
}

/* ===== 場面3（補強）：Aの生成を保留 → Bへ切替 → Bの下書きを保存 → Aの成功応答 → 再読込してもBの下書きがそのまま ===== */
{
  const S = '施策切替の補強';
  const { page, BASE, state, close } = await openExec(true);
  await selectProject(page, '既存顧客の保守契約更新');
  await openMeeting(page);
  await sendChat(page, '会議メモ：Aの施策の会議内容（補強）');
  await fetch(`${BASE}/__gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hold: true }) });
  await sendChat(page, '今日の議事録を作って');
  const held = await waitFor(async () => (await (await fetch(`${BASE}/__generate-requests`)).json()).length > 0, 8000);
  check(S, 'Aの生成リクエストが届き、応答は保留されている', held);
  await selectProject(page, '新規顧客開拓');
  await openMeeting(page);
  await field(page, '会議メモ').fill('Bの施策の固有の内容（補強）');
  await meetingSection(page).getByRole('button', { name: '下書き保存' }).click({ timeout: 8000 }).catch(() => null);
  const bSaved = await waitFor(async () => (await meetingSection(page).innerText()).includes('下書き保存済み'), 8000);
  check(S, 'Bの下書きを保存できる（下書き保存済み）', bSaved);
  await fetch(`${BASE}/__gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ release: true }) });
  await sleep(2500);
  const bMemoAfterA = await valueOf(page, '会議メモ');
  const bProgressAfterA = await valueOf(page, '進捗・課題');
  check(S, 'Aの成功応答の後も、Bの画面に、Aの内容が出ない', bMemoAfterA.includes('Bの施策の固有') && !bMemoAfterA.includes('Aの施策') && !bProgressAfterA.includes('Aの施策') && !bProgressAfterA.includes('メモを反映'), `会議メモ=${bMemoAfterA.slice(0, 50)} / 進捗=${bProgressAfterA.slice(0, 50)}`);
  await page.reload();
  await page.waitForSelector('textarea', { timeout: 20000 });
  await sleep(2000);
  await selectProject(page, '新規顧客開拓');
  await sleep(800);
  await meetingSection(page).getByRole('button', { name: /・下書き/ }).first().dispatchEvent('click');
  await sleep(1500);
  const reMemo = await valueOf(page, '会議メモ');
  const reProgress = await valueOf(page, '進捗・課題');
  check(S, '再読込後もBの下書きがそのまま（Bの会議メモが残り、Aの内容がない）', reMemo.includes('Bの施策の固有') && !reMemo.includes('Aの施策') && !reProgress.includes('Aの施策') && !reProgress.includes('メモを反映'), `会議メモ=${reMemo.slice(0, 60)} / 進捗=${reProgress.slice(0, 40)}`);
  const rows = await state.plan.env.sql("select project_id, notes, minutes::text as minutes from stage5_project_meetings where status = 'draft'");
  const bRow = rows.find((r) => String(r.notes).includes('Bの施策の固有'));
  const aLeak = rows.some((r) => String(r.notes).includes('Aの施策') || String(r.minutes).includes('Aの施策') || String(r.minutes).includes('メモを反映'));
  check(S, '保存データ：Bの下書きだけが残り、Aの内容は保存されていない', !!bRow && bRow.project_id === 'fict-proj-referral-sales' && !aLeak, `行数=${rows.length}`);
  await close();
}

const pass = results.filter((r) => r.pass).length;
const lines = [
  '# STAGE5：議事録（実行画面・隔離DB・議事録API）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は固定。議事録は隔離DB（PGlite）で、架空の企業・利用者のもの。議事録のAPIは route.ts をそのまま使う。外部への通信は止めて記録する。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
  `- 外部への通信: ${externalRequests.length}件${externalRequests.length ? '（' + externalRequests.slice(0, 3).join(' / ') + '）' : ''}`,
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage5-meetings-summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
process.exit(pass === results.length && externalRequests.length === 0 ? 0 : 1);
