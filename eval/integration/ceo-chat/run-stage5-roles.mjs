/* STAGE5：役割ごとに、同じ会社・同じ案件・同じ月で「通常画面の手入力」「相談パネルからの登録」を照合する。
 * 保存は隔離DB（PGlite）へ送る。隔離DBは権限（RLS）を再現しないため、保存の権限は本番DBの定義（静的な確認）で別に判断する。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage5-roles.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0, { planApi: true });
const BASE = `http://127.0.0.1:${port}`;
const externalRequests = [];
const env = state.plan.env;
const projectId = state.plan.projectId;
const STRATEGY_A = '00000000-0000-4000-8000-0000000057a1';
const KR_COUNT = 'kr-renew-count';
const KR_LABEL = '更新案内の送付件数';
const YEAR = new Date().getFullYear();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000, step = 150) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}

async function dbDepartments() {
  return JSON.parse(JSON.stringify((await env.strategyRow(STRATEGY_A)).departments));
}
async function dbKrActual() {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) if (p.id === projectId) {
    const kr = (p.okrsV2 ?? []).find((k) => k.id === KR_COUNT);
    return kr?.actual ?? null;
  }
  return null;
}
async function resetKrActual() {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) if (p.id === projectId) {
    p.okrsV2 = (p.okrsV2 ?? []).map((k) => (k.id === KR_COUNT ? { ...k, actual: undefined } : k));
  }
  await env.setStrategyA(depts);
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(BASE)) return route.continue();
  externalRequests.push(url);
  return route.abort();
});

async function freshPage(role) {
  const page = await context.newPage();
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}/?path=/execution&role=${role}`);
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

/* 相談パネル：同じ案件・同じ月・同じ件数で依頼し、入力案が出るか（承認はしない） */
async function chatEntry(role) {
  await resetKrActual();
  const page = await freshPage(role);
  await send(page, 'この案件の3月のKPI実績を12件で登録して');
  const card = await waitFor(async () => (await page.getByRole('button', { name: '承認して保存' }).count()) > 0, 6000);
  const text = await bodyText(page);
  const denied = text.includes('この操作は管理職以上が行えます');
  const result = {
    card,
    denied,
    reply: card ? `入力案を作った（${YEAR}-03・12件）` : denied ? '役割の案内で停止' : '案内なし',
    saved: (await dbKrActual()) != null,
  };
  await page.close();
  return result;
}

const rows = [];
for (const role of ['member', 'manager', 'admin']) {
  const chat = await chatEntry(role);
  rows.push({ role, chat });
}
await resetKrActual();

const yes = (b) => (b ? 'できる' : 'できない');
const lines = [
  '# STAGE5：役割ごとの照合（同じ会社・同じ案件・同じ対象月：' + YEAR + '-03、12件）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  '- 隔離DBは権限（RLS）を再現しない。保存の権限は、本番DBの定義（supabase/schema_remote_20260708.sql の strategy_update）で別に確認する。',
  '',
  '| 役割 | 通常画面の手入力（コードと定義による。検証環境では一覧に出ないため実画面未確認） | 相談パネルからの登録（実画面・入力案） | 相談の返答 |',
  '|---|---|---|---|',
  ...rows.map((r) => `| ${r.role} | 表示：全役割（制限なし）／保存：全メンバー（strategy_update） | ${yes(r.chat.card)} | ${r.chat.reply} |`),
  '',
  '外部への通信: ' + (externalRequests.length === 0 ? 'なし' : externalRequests.slice(0, 3).join(' / ')),
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage5-roles.md'), lines.join('\n'));
console.log(lines.join('\n'));
await browser.close();
server.close();
process.exit(0);
