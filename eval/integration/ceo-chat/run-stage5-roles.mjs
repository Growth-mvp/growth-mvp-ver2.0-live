/* STAGE5：役割（一般社員の担当・非担当、管理職、管理者）ごとに、実際のSTAGE5画面で「通常画面の手入力」と「相談パネルからの登録」を確かめる。
 * 隔離DB（PGlite）の案件：施策Aは実行を開始し、担当者は一般社員alice。施策Bは同じ担当者で、開始していない。
 * 保存は検証サーバーの隔離DBへ送る（権限のDB定義そのものは再現しない。承認前の確認は本番と同じ判定を通す）。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage5-roles.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0, { planApi: true, started: true, twoProjects: true });
const BASE = `http://127.0.0.1:${port}`;
const externalRequests = [];
const env = state.plan.env;
const PROJECT_A = state.plan.projectId;
const PROJECT_B = state.plan.notStartedProjectId;
const STRATEGY_A = '00000000-0000-4000-8000-0000000057a1';
const KR_A = 'kr-renew-count';
const KR_B = 'kr-count-b';
const KR_LABEL = '更新案内の送付件数';
const YEAR_NEXT = new Date().getFullYear() + 1;
const USERS = {
  alice: { id: '00000000-0000-4000-8000-00000000a11c', role: 'member', note: '一般社員（施策Aの担当者）' },
  bob: { id: '00000000-0000-4000-8000-00000000b0b0', role: 'member', note: '一般社員（施策Aの担当者ではない）' },
  manager: { id: '00000000-0000-4000-8000-00000000d00d', role: 'manager', note: '管理職' },
  admin: { id: '00000000-0000-4000-8000-0000000ad00d', role: 'admin', note: '管理者' },
};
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
async function dbKr(projectId, krId) {
  for (const d of await dbDepartments()) for (const p of d.projects ?? []) if (p.id === projectId) {
    return (p.okrsV2 ?? []).find((k) => k.id === krId) ?? null;
  }
  return null;
}
async function dbActual(projectId, krId) {
  return (await dbKr(projectId, krId))?.actual ?? null;
}
/* 場面の開始時に、両施策の件数の実績を空にする（前の場面の値を残さない） */
async function resetActuals() {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) p.okrsV2 = (p.okrsV2 ?? []).map((k) => (k.id === KR_A || k.id === KR_B ? { ...k, actual: undefined } : k));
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

async function openScreen(user) {
  const page = await context.newPage();
  page.on('pageerror', (e) => externalRequests.push(`pageerror: ${String(e.message).slice(0, 160)}`));
  await page.goto(`${BASE}/exec?path=/execution&role=${user.role}&uid=${user.id}`);
  await page.waitForSelector('textarea[placeholder="質問を入力してください"]:not([disabled])', { timeout: 30000 });
  await sleep(1500);
  return page;
}
async function send(page, text) {
  await page.locator('textarea[placeholder="質問を入力してください"]').fill(text);
  await page.locator('textarea[placeholder="質問を入力してください"]').press('Enter');
  await sleep(1500);
  await waitFor(async () => !(await page.locator('textarea[placeholder="質問を入力してください"]').isDisabled()), 8000, 200);
  await sleep(600);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);

/* 手入力：施策を開き、「実績の登録」に対象年月と件数を入れて保存する */
async function manualEntry(user, projectTitle, projectId, krId, krLabel) {
  const page = await openScreen(user);
  await page.getByText(projectTitle).first().click().catch(() => {});
  await sleep(1200);
  const summary = page.locator('summary', { hasText: '実績の登録（財務・KPI・KR）' });
  if ((await summary.count()) === 0) {
    await page.close();
    return { opened: false, message: '実績の登録の欄が出ない', saved: false };
  }
  await summary.first().click({ force: true });
  await sleep(600);
  await page.getByLabel('対象年月').fill(`${YEAR_NEXT}-03`);
  const input = page.getByLabel(`${krLabel}の実績値（件）`);
  if ((await input.count()) === 0) {
    await page.close();
    return { opened: true, message: 'KPIの入力欄が出ない', saved: false };
  }
  await input.fill('12');
  await page.getByRole('button', { name: '実績を保存' }).click({ force: true });
  await waitFor(async () => /件保存しました|保存できませんでした|一部だけ保存/.test(await bodyText(page)), 10000);
  const text = await bodyText(page);
  const message = (text.match(/(\d{4}-\d{2} の実績を[^\n]*|保存できませんでした[^\n]*|一部だけ[^\n]*)/)?.[1] ?? '（表示なし）').slice(0, 160);
  await page.close();
  const actual = await dbActual(projectId, krId);
  return { opened: true, message, saved: actual?.asOf === `${YEAR_NEXT}-03` && actual?.value === 12, actual };
}

/* 相談：同じ依頼を送る。入力案が出て、承認するよう指定されていれば承認し、保存と再読み込み後の値を確かめる */
async function chatEntry(user, approve, projectTitle) {
  const page = await openScreen(user);
  // 画面で施策を選んでから、「この案件」として依頼する
  await page.getByText(projectTitle).first().click().catch(() => {});
  await sleep(1200);
  await send(page, 'この案件の3月のKPI実績を12件で登録して');
  const card = await waitFor(async () => (await page.getByRole('button', { name: '承認して保存' }).count()) > 0, 6000);
  const text = await bodyText(page);
  const reply = (text.match(/(「[^「」]*」の[^\n]*(入力案|登録できません|保存しませんでした)[^\n]*|どの案件[^\n]*|[^\n]*対象年[^\n]*|[^\n]*確認できませんでした[^\n]*)/)?.[1] ?? '（返答なし）');
  let saved = false;
  let afterReload = null;
  if (card && approve) {
    await page.getByRole('button', { name: '承認して保存' }).first().click();
    const done = await waitFor(async () => (await bodyText(page)).includes('で保存しました'), 8000);
    const actual = await dbActual(PROJECT_A, KR_A);
    saved = done && actual?.asOf === `${YEAR_NEXT}-03`;
    await page.reload();
    await page.waitForSelector('textarea[placeholder="質問を入力してください"]:not([disabled])', { timeout: 30000 });
    await sleep(1500);
    afterReload = await page.evaluate(() => {
      for (const d of window.__harnessStore.getState().departments) for (const p of d.projects ?? []) for (const k of p.okrsV2 ?? []) if (k.id === 'kr-renew-count') return k.actual ?? null;
      return null;
    });
  }
  await page.close();
  return { card, reply: reply.slice(0, 160), saved, afterReload };
}

const cases = [
  { id: 'alice-A', user: 'alice', title: '既存顧客の保守契約更新', projectId: PROJECT_A, krId: KR_A, label: '施策A（開始済み）', approve: true },
  { id: 'bob-A', user: 'bob', title: '既存顧客の保守契約更新', projectId: PROJECT_A, krId: KR_A, label: '施策A（開始済み）', approve: false },
  { id: 'manager-A', user: 'manager', title: '既存顧客の保守契約更新', projectId: PROJECT_A, krId: KR_A, label: '施策A（開始済み）', approve: false },
  { id: 'admin-A', user: 'admin', title: '既存顧客の保守契約更新', projectId: PROJECT_A, krId: KR_A, label: '施策A（開始済み）', approve: false },
  { id: 'alice-B', user: 'alice', title: '新規顧客開拓', projectId: PROJECT_B, krId: KR_B, label: '施策B（未開始）', approve: false },
];
const rows = [];
for (const c of cases) {
  await resetActuals();
  const manual = await manualEntry({ ...USERS[c.user] }, c.title, c.projectId, c.krId, KR_LABEL);
  await resetActuals();
  const chat = await chatEntry({ ...USERS[c.user] }, c.approve, c.title);
  rows.push({ ...c, manual, chat });
}
await resetActuals();

const lines = [
  `# STAGE5：役割ごとの照合（実画面・隔離DB。対象年月：${YEAR_NEXT}-03、12件）`,
  '',
  `- 実行: ${new Date().toISOString()}`,
  '- 施策A：一般社員aliceが担当。実行を開始済み。施策B：同じ担当者で、開始していない。',
  '- 保存は隔離DBへ。承認前の確認（authorize）は本番と同じ判定（担当者・開始・中止・対象年月）。権限のDB定義（RLS）は隔離DBでは再現しない。',
  '',
  '| 対象 | 利用者 | 手入力（実画面） | 手入力の結果（DB） | 相談の返答 | 相談の入力案 | 承認・保存 | 再読み込み後の値 |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => {
    const u = USERS[r.user];
    const approved = r.chat.approve === undefined ? (r.approve ? (r.chat.saved ? '保存された' : '保存されない') : '—') : '—';
    return `| ${r.label} | ${u.note} | ${r.manual.opened ? '操作できた' : '操作できない'} | ${r.manual.saved ? '保存された' : '保存されない'}：${r.manual.message} | ${r.chat.reply} | ${r.chat.card ? 'あり' : 'なし'} | ${r.approve ? (r.chat.saved ? '保存された' : '保存されない') : approved} | ${r.chat.afterReload ? `${r.chat.afterReload.asOf} ${r.chat.afterReload.value}件` : '—'} |`;
  }),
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
