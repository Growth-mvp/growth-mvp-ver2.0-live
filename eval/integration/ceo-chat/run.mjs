/* 実際の CEOChatPanel を Chromium で操作し、画面の返答と保存先（テスト用）の内容を照合する。
 * 利用者と同じく、反映後は画面左下の「全体保存」を押して保存する。AI応答は server.mjs の台本（固定）。
 * 外部への通信は止めて記録し、1件でもあれば失敗にする。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0);
const BASE = `http://127.0.0.1:${port}`;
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

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(BASE)) return route.continue();
  externalRequests.push(url);
  return route.abort();
});

async function freshPage() {
  await fetch(`${BASE}/__reset`, { method: 'POST' });
  const page = await context.newPage();
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}/`);
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  return page;
}
async function send(page, text, { expectAsk = true } = {}) {
  const before = state.asks.length;
  await page.locator('textarea').first().fill(text);
  await page.locator('textarea').first().press('Enter');
  if (expectAsk) await waitFor(() => state.asks.length > before, 8000);
  await sleep(900);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
async function saves() {
  return (await (await fetch(`${BASE}/__state`)).json()).saves;
}
/* 保存先に最後に入った内容の課題一覧（保存が無ければ空） */
async function savedTitles() {
  const s = await saves();
  return s.length ? s[s.length - 1].stage1Issues.map((i) => i.title) : [];
}
async function clickSave(page) {
  const btn = page.getByRole('button', { name: /全体保存/ }).first();
  await btn.waitFor({ timeout: 5000 });
  await waitFor(async () => !(await btn.isDisabled()), 6000, 200);
  await btn.click();
  await sleep(1200);
}
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ===== 場面1：理由を聞いてから「では登録して」→「はい」 ===== */
{
  const S = 'D2：理由を聞いてから登録';
  const page = await freshPage();
  await send(page, '新規商談が増えず困っています。');
  check(S, '提案が画面に出る', (await bodyText(page)).includes('経営課題として記録しましょうか'));
  await send(page, 'なぜそれが課題なの？');
  check(S, '理由を聞いても提案は閉じず、通常の相談として答える', (await bodyText(page)).includes('売上の計画に直接響く'));
  await send(page, 'では登録して', { expectAsk: false });
  const replied = await waitFor(async () => (await bodyText(page)).includes('入力欄に反映しました'), 8000);
  check(S, '画面の返答：経営課題を入力欄に反映したと出る', replied, '');
  await clickSave(page);
  const t1 = await savedTitles();
  check(S, '「では登録して」の後、保存すると提示した課題が1件保存される', sameList(t1, ['新規商談が増えない']), `保存内容の課題=${JSON.stringify(t1)}`);
  await send(page, 'はい');
  await clickSave(page);
  const t2 = await savedTitles();
  check(S, '「はい」で二重登録されない（保存内容の課題は1件のまま）', sameList(t2, ['新規商談が増えない']), `保存内容の課題=${JSON.stringify(t2)}`);
  await page.close();
}

/* ===== 場面2：「経営課題として〇〇を追加して」 ===== */
{
  const S = '明示の依頼';
  const page = await freshPage();
  await send(page, '経営課題として「新規商談が増えない」を追加して。', { expectAsk: false });
  await sleep(600);
  const approve = page.getByRole('button', { name: '承認して保存' });
  if (await approve.count()) await approve.first().click().catch(() => {});
  await sleep(800);
  const text = await bodyText(page);
  check(S, '画面の返答：指定した課題を入力欄に入れたと出る', text.includes('新規商談が増えない'), '');
  await clickSave(page);
  const t = await savedTitles();
  check(S, '指定した課題が1件保存され、画面の返答と一致する', sameList(t, ['新規商談が増えない']), `保存内容の課題=${JSON.stringify(t)}`);
  await page.close();
}

/* ===== 場面3：辞退 → 別の相談 → 「はい」 ===== */
{
  const S = '辞退';
  const page = await freshPage();
  await send(page, '新規商談が増えず困っています。');
  await send(page, '今回は登録しない');
  await send(page, '別の相談です。売上の話をしたい。');
  await send(page, 'はい');
  await clickSave(page);
  const t = await savedTitles();
  check(S, '辞退した課題は保存されず、保存件数は0件のまま', t.length === 0, `保存内容の課題=${JSON.stringify(t)}`);
  check(S, '辞退後、「はい」で提案が再表示・再反映されない', !(await bodyText(page)).includes('どの経営課題を登録しますか'), '');
  await page.close();
}

/* ===== 場面4：課題Aの提案 → 課題Bが話題 → 「これを登録して」 ===== */
{
  const S = '対象が曖昧';
  const page = await freshPage();
  await send(page, '新規商談が増えず困っています。');
  await send(page, '営業の教育も話題になっています。');
  await send(page, 'これを登録して', { expectAsk: false });
  await sleep(800);
  const text = await bodyText(page);
  check(S, '曖昧なら、候補名を示して一度確認する', text.includes('どの経営課題を登録しますか'), '');
  await clickSave(page);
  const t0 = await savedTitles();
  check(S, '選択前は保存0件', t0.length === 0, `保存内容の課題=${JSON.stringify(t0)}`);
  await send(page, '新規商談が増えないを登録して', { expectAsk: false });
  await clickSave(page);
  const t1 = await savedTitles();
  check(S, '選択後は、選んだ課題だけが1件保存される', sameList(t1, ['新規商談が増えない']), `保存内容の課題=${JSON.stringify(t1)}`);
  await page.close();
}

const externalCount = externalRequests.length;
check('全体', '外部への通信がない（あれば失敗）', externalCount === 0, externalRequests.slice(0, 5).join(' / '));
const pass = results.filter((r) => r.pass).length;
const lines = [
  '# CEOチャット：隔離ハーネスでの実画面検証（AI応答は固定の台本）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は台本（固定）。実AIの回答評価とは別。認証・保存先はテスト用。外部のSupabaseへの通信は止めて記録する。保存は、利用者と同じく画面左下の「全体保存」で行う。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
await browser.close();
server.close();
process.exit(pass === results.length ? 0 : 1);
