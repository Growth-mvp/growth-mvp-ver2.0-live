/* STAGE4（実行計画書の入力操作）を、実際の CEOChatPanel で確かめる。
 * 隔離DB（PGlite）の計画書（実施事項2件）に対して、承認・保存の既存の経路を通す。外部への通信は止めて記録する。
 * AI応答は台本（固定）。計画の変更は、画面の承認カードを押したときだけ起きる。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage4.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0, { planApi: true });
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

const env = state.plan.env;
const projectId = state.plan.projectId;
const planRow = async () => (await env.planRows()).find((r) => r.project_id === projectId);
const draftActions = (row) => {
  const d = row.ai_draft?.plan ?? row.ai_draft;
  return (d?.section2?.actions ?? []).map((a) => ({ order: a.order, title: a.title, dueYm: a.dueYm }));
};
const editsOf = async () => ((await planRow())?.user_edits ?? {});
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const nextYear = new Date().getFullYear() + 1;
const DUE_1 = `${nextYear}-03`;

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(BASE)) return route.continue();
  externalRequests.push(url);
  return route.abort();
});

async function freshPage() {
  const page = await context.newPage();
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}/?path=/okr`);
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  return page;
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

/* ===== 場面2：期限の相談は、変更の案にしない ===== */
{
  const S = '相談';
  const before = await editsOf();
  const page = await freshPage();
  await send(page, '期限を延ばした方がいい？');
  check(S, '承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '計画の修正が変わらない', sameJson(await editsOf(), before), JSON.stringify(await editsOf()));
  await page.close();
}

/* ===== 場面3：対象が曖昧な指示は、候補を示して一度だけ確認する ===== */
{
  const S = '曖昧';
  const before = await editsOf();
  const page = await freshPage();
  await send(page, 'どちらかの期限を変えて');
  const text = await bodyText(page);
  const count = text.split('どの実施事項の期限か教えてください').length - 1;
  check(S, '候補名を示して、確認が1回だけ出る', count === 1 && text.includes('試作品評価') && text.includes('顧客ヒアリング'), `確認の出現=${count}`);
  check(S, '承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '計画の修正が変わらない', sameJson(await editsOf(), before));
  await page.close();
}

/* ===== 場面4：日付の指定は、黙って月に丸めない ===== */
{
  const S = '日付';
  const before = await editsOf();
  const page = await freshPage();
  await send(page, 'この案件の『試作品評価』の期限を3月15日に変えて');
  const text = await bodyText(page);
  check(S, '「この計画は月単位です」と月で確認する', /この計画は月単位です。\d{4}年3月に変更しますか/.test(text));
  check(S, '承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '計画の修正が変わらない', sameJson(await editsOf(), before));
  await page.close();
}

/* ===== 場面1：対象の1件だけ、来年3月に変える（承認→保存→再読み込み） ===== */
{
  const S = '変更';
  const page = await freshPage();
  await send(page, 'この案件の『試作品評価』の期限を来年3月に変えて');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '承認カードが出る（変更の案。まだ保存しない）', shown);
  const beforeApprove = await editsOf();
  check(S, '承認前は保存されていない', !(`action:1:due` in beforeApprove));
  if (shown) await btn.click();
  const saved = await waitFor(async () => (await bodyText(page)).includes('保存しました'), 8000);
  check(S, '承認後に「保存しました」と出る', saved);
  const after = await editsOf();
  check(S, `対象の1件だけが ${DUE_1} になる`, after['action:1:due'] === DUE_1, JSON.stringify(after));
  check(S, '他の実施事項は変わらない（修正は1件だけ）', sameJson(Object.keys(after), ['action:1:due']), JSON.stringify(Object.keys(after)));
  const row = await planRow();
  const acts = draftActions(row);
  check(S, '計画書の草案（AI原案）は書き換わらない', acts[0]?.dueYm === '2026-09' && acts[1]?.dueYm === '2026-10', JSON.stringify(acts));

  await page.reload();
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  await send(page, 'この案件の『試作品評価』の期限を来年3月に変えて');
  check(S, '再読み込み後も、保存された期限を読んでいる（すでに同じ年月と返す）', (await bodyText(page)).includes(`すでに${DUE_1}です`));
  check(S, '再読み込み後の再指示で、保存内容は変わらない', sameJson(await editsOf(), after));
  await page.close();
}

/* ===== 場面5：採用（承認カード → 採用の記録）。採用の後の同じ指示は、採用済みと返る ===== */
{
  const S = '採用';
  const page = await freshPage();
  await send(page, '計画の採用は見送りたい');
  check(S, '「見送り」の相談では、承認カードが出ない', (await approveButtons(page).count()) === 0);
  const before = await editsOf();
  await send(page, 'この計画を採用して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '採用の承認カードが出る（まだ採用しない）', shown);
  check(S, '承認前は採用されていない', (await planRow()).adoption == null);
  if (shown) await btn.click();
  const done = await waitFor(async () => (await bodyText(page)).includes('採用しました'), 8000);
  check(S, '承認後に「採用しました」と出る', done);
  const row = await planRow();
  check(S, '採用の記録が保存される', row.adoption != null);
  check(S, '計画の修正の内容は変わらない', sameJson(await editsOf(), before));
  await send(page, 'この計画を採用して');
  const text = await bodyText(page);
  check(S, '採用済みの計画は、もう一度の承認カードを出さず「すでに採用されています」と返す', text.includes('すでに採用されています') && (await approveButtons(page).count()) === 0);
  await page.close();
}

const externalCount = externalRequests.length;
check('全体', '外部への通信がない（あれば失敗）', externalCount === 0, externalRequests.slice(0, 5).join(' / '));
const pass = results.filter((r) => r.pass).length;
const lines = [
  '# STAGE4：CEOチャットの実行計画書の入力操作（隔離ハーネス・実画面）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は台本（固定）。計画書は隔離DB（PGlite）で、架空の企業・利用者のもの。外部への通信は止めて記録する。',
  '- 期限は月単位。日付の指定は月で確認し、黙って丸めない。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage4-summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
await browser.close();
server.close();
process.exit(pass === results.length ? 0 : 1);
