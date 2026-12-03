/* STAGE5：相談の「この案件の○月のKPI実績を○件で登録して」を、実際の CEOChatPanel から確かめる。
 * 隔離DB（PGlite）の案件の「件」のKPIに、承認の後の保存（部分保存）を通す。AI応答は台本（固定）。外部への通信は止めて記録する。
 * 実行：node eval/integration/ceo-chat/build.mjs && node eval/integration/ceo-chat/run-stage5.mjs */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { server, state, port } = await startServer(0, { planApi: true, started: true });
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
const STRATEGY_A = '00000000-0000-4000-8000-0000000057a1';
const KR_COUNT = 'kr-renew-count';
const KR_VISIT = 'kr-renew-visit';
const YEAR = new Date().getFullYear();
const MARCH_YM = `${YEAR + 1}-03`;

async function dbDepartments() {
  return JSON.parse(JSON.stringify((await env.strategyRow(STRATEGY_A)).departments));
}
async function dbProject() {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) if (p.id === projectId) return p;
  return null;
}
async function dbKr(krId) {
  const p = await dbProject();
  return (p?.okrsV2 ?? []).find((k) => k.id === krId) ?? null;
}
/* 案件のKPI（件数）を、テスト用に差し替える（データの変更は、この関数だけで行う） */
async function mutateProjectKrs(mutate) {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) if (p.id === projectId) p.okrsV2 = mutate(p.okrsV2 ?? []);
  await env.setStrategyA(depts);
}

/* 案件そのもの（中止の記録など）を、テスト用に差し替える */
async function mutateProject(mutate) {
  const depts = await dbDepartments();
  for (const d of depts) for (const p of d.projects ?? []) if (p.id === projectId) mutate(p);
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

async function freshPage(role = 'admin') {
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
const approveButtons = (page) => page.getByRole('button', { name: '承認して保存' });
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const ORIGINAL = await dbDepartments();

/* ===== 場面1：相談だけでは、値を変えない ===== */
{
  const S = '相談';
  const before = await dbKr(KR_COUNT);
  const page = await freshPage();
  await send(page, 'この案件の3月のKPI実績は何件ですか？');
  check(S, '相談には、承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '相談では、実績の値が変わらない', sameJson(await dbKr(KR_COUNT), before));
  await page.close();
}

/* ===== 場面2：「件」のKPIが複数あるときは、どれかを聞き返し、保存しない ===== */
{
  const S = '曖昧';
  await mutateProjectKrs((krs) => [...krs, { id: KR_VISIT, label: '訪問件数', target: 50, unit: '件', due: '2027-03', owner: null }]);
  const page = await freshPage();
  const before = await dbKr(KR_COUNT);
  await send(page, 'この案件の3月のKPI実績を12件で登録して');
  const text = await bodyText(page);
  check(S, '件数のKPIが複数なら、どのKPIかを聞き返す（候補の名前を示す）', text.includes('どのKPIの実績か教えてください') && text.includes('更新案内の送付件数') && text.includes('訪問件数'));
  check(S, '聞き返しの間は、承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '聞き返しの間は、実績が変わらない', sameJson(await dbKr(KR_COUNT), before) && (await dbKr(KR_VISIT))?.actual == null);
  await page.close();
  await mutateProjectKrs((krs) => krs.filter((k) => k.id !== KR_VISIT));
}

/* ===== 場面3：承認 → 保存 → 再読み込み後も保存された値が見える（他のKPIは変わらない） ===== */
{
  const S = '登録';
  const krsBefore = (await dbProject()).okrsV2;
  const page = await freshPage();
  await send(page, 'この案件の3月のKPI実績を12件で登録して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '一つに決まると、承認カードが出る（まだ保存しない）', shown);
  check(S, '承認の前は、実績が保存されていない', (await dbKr(KR_COUNT))?.actual == null);
  if (shown) await btn.click();
  const saved = await waitFor(async () => (await bodyText(page)).includes('で保存しました'), 8000);
  check(S, '承認後に「保存しました」と出る', saved);
  const kr = await dbKr(KR_COUNT);
  check(S, `保存の内容：${MARCH_YM} の実績が 12件`, kr?.actual?.value === 12 && kr?.actual?.asOf === MARCH_YM, JSON.stringify(kr?.actual ?? null));
  const krsAfter = (await dbProject()).okrsV2;
  const others = (list) => list.filter((k) => k.id !== KR_COUNT);
  check(S, '他のKPIと目標・期限は変わらない', sameJson(others(krsAfter), others(krsBefore)));
  await page.reload();
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  const shownAfterReload = await page.evaluate(() => {
    const depts = (window).__harnessStore.getState().departments;
    for (const d of depts) for (const p of d.projects ?? []) for (const k of p.okrsV2 ?? []) if (k.id === 'kr-renew-count') return k.actual ?? null;
    return null;
  });
  check(S, '再読み込み後も、画面に保存した値が出る', shownAfterReload?.value === 12 && shownAfterReload?.asOf === MARCH_YM, JSON.stringify(shownAfterReload));
  await page.close();
}

/* ===== 場面4：承認の前に実績が変わったら、保存せず、もう一度指示を求める ===== */
{
  const S = '変化';
  const page = await freshPage();
  await send(page, 'この案件の5月のKPI実績を7件で登録して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '5月の入力案の承認カードが出る', shown);
  // 画面の実績だけを変える（入力案を作った後に、他の操作で実績が変わった状態）
  await page.evaluate(() => {
    const st = window.__harnessStore;
    const depts = st.getState().departments.map((d) => ({
      ...d,
      projects: (d.projects ?? []).map((p) => ({
        ...p,
        okrsV2: (p.okrsV2 ?? []).map((k) => (k.id === 'kr-renew-count' ? { ...k, actual: { value: 99, asOf: '2026-04', recordedAt: new Date().toISOString() } } : k)),
      })),
    }));
    st.setState({ departments: depts });
  });
  if (shown) await btn.click();
  const stale = await waitFor(async () => (await bodyText(page)).includes('実績が変わったため、保存しません'), 8000);
  check(S, '実績が変わっていたら、保存せず、もう一度指示を求める', stale);
  const kr = await dbKr(KR_COUNT);
  check(S, '保存されていない（5月の記録は無い）', !((await dbKr(KR_COUNT))?.actual?.asOf === `${YEAR + 1}-05`), JSON.stringify(kr?.actual ?? null));
  await page.close();
}

/* ===== 場面5：年の指定。返答と承認カードに、年を含めた対象月を示し、指定した年にだけ保存する ===== */
{
  const S = '年';
  await mutateProjectKrs((krs) => krs.map((k) => (k.id === KR_COUNT ? { ...k, actual: undefined } : k)));
  const page = await freshPage();
  await send(page, 'この案件の2025年3月のKPI実績を12件で登録して');
  let text = await bodyText(page);
  check(S, '返答に、年を含めた対象月（2025年3月（2025-03））が出て、まだ保存していないと分かる', text.includes('2025年3月（2025-03）') && text.includes('まだ保存していません'));
  check(S, '入力案の段階では、保存されていない', (await dbKr(KR_COUNT))?.actual == null);
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '指定した年の入力案に承認カードが出る', shown);
  if (shown) await btn.click();
  const saved = await waitFor(async () => (await bodyText(page)).includes('で保存しました'), 8000);
  check(S, '承認後、指定した年（2025-03）の実績として保存される', saved && (await dbKr(KR_COUNT))?.actual?.asOf === '2025-03' && (await dbKr(KR_COUNT))?.actual?.value === 12, JSON.stringify((await dbKr(KR_COUNT))?.actual ?? null));
  await page.close();

  const page2 = await freshPage();
  await send(page2, 'この案件の来年の3月のKPI実績を5件で登録して');
  text = await bodyText(page2);
  check(S, '「来年の3月」は今年の翌年（' + (YEAR + 1) + '年3月（' + (YEAR + 1) + '-03））で返る', text.includes(`${YEAR + 1}年3月（${YEAR + 1}-03）`));
  check(S, '来年の入力案は、承認するまで保存されない', (await dbKr(KR_COUNT))?.actual?.asOf === '2025-03');
  await page2.close();
}

/* ===== 場面6：承認の前に施策を中止した。中止月より後の月は保存せず、理由を示し、既存の実績は変えない ===== */
{
  const S = '中止';
  const page = await freshPage();
  await send(page, 'この案件の2027年1月のKPI実績を9件で登録して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '中止の前に、2027年1月の入力案が出る', shown);
  const before = (await dbKr(KR_COUNT))?.actual ?? null;
  const stoppedAt = new Date().toISOString();
  const lifecycle = { status: 'STOPPED', changedAt: stoppedAt, changedBy: '00000000-0000-4000-8000-00000000a11c', stoppedAt };
  await mutateProject((p) => {
    p.lifecycle = lifecycle;
  });
  await page.evaluate(({ pid, life }) => {
    const st = window.__harnessStore;
    const depts = st.getState().departments.map((d) => ({
      ...d,
      projects: (d.projects ?? []).map((p) => (p.id === pid ? { ...p, lifecycle: life } : p)),
    }));
    st.setState({ departments: depts });
  }, { pid: projectId, life: lifecycle });
  if (shown) await btn.click();
  const refused = await waitFor(async () => (await bodyText(page)).includes('実績は保存しませんでした'), 8000);
  const text = await bodyText(page);
  check(S, '承認時に理由が出る（中止した月より後の実績は登録できない。2027年1月（2027-01）を示す）', refused && text.includes('2027年1月（2027-01）') && text.includes('中止した月'));
  check(S, '保存されず、既存の実績は変わらない', sameJson((await dbKr(KR_COUNT))?.actual ?? null, before));
  await page.reload();
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  const afterReload = await page.evaluate(() => {
    for (const d of window.__harnessStore.getState().departments) for (const p of d.projects ?? []) for (const k of p.okrsV2 ?? []) if (k.id === 'kr-renew-count') return k.actual ?? null;
    return null;
  });
  check(S, '再読み込み後も既存の実績値が変わっていない', sameJson(afterReload, before), JSON.stringify(afterReload));
  await page.close();
}

/* ===== 場面7：別の画面で施策が中止された（この画面は古いまま）。入力案の承認では、保存されず、理由を示す ===== */
{
  const S = '別画面中止';
  await mutateProject((p) => {
    delete p.lifecycle;
  });
  const page = await freshPage();
  await send(page, 'この案件の2027年2月のKPI実績を4件で登録して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '中止の前に、2027年2月の入力案が出る', shown);
  const before = (await dbKr(KR_COUNT))?.actual ?? null;
  // 中止は、別の画面（データベース）でだけ行う。この画面の施策の状態は古いまま
  const stoppedAt = new Date().toISOString();
  await mutateProject((p) => {
    p.lifecycle = { status: 'STOPPED', changedAt: stoppedAt, changedBy: '00000000-0000-4000-8000-00000000a11c', stoppedAt };
  });
  if (shown) await btn.click();
  const refused = await waitFor(async () => (await bodyText(page)).includes('実績は保存しませんでした'), 8000);
  const text = await bodyText(page);
  check(S, '承認時に理由が出る（2027年2月（2027-02）、中止した月より後）', refused && text.includes('2027年2月（2027-02）') && text.includes('中止した月'));
  check(S, '保存されず、既存の実績は変わらない', sameJson((await dbKr(KR_COUNT))?.actual ?? null, before));
  await page.close();
}

const externalCount = externalRequests.length;
check('全体', '外部への通信がない（あれば失敗）', externalCount === 0, externalRequests.slice(0, 5).join(' / '));
const pass = results.filter((r) => r.pass).length;
const lines = [
  '# STAGE5：相談からのKPI実績の登録（隔離ハーネス・実画面）',
  '',
  `- 実行: ${new Date().toISOString()}`,
  `- 結果: ${pass}/${results.length} 件が期待どおり`,
  '- 注意：AI応答は台本（固定）。案件は隔離DB（PGlite）の架空のもの。外部への通信は止めて記録する。',
  '',
  ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} [${r.scenario}] ${r.name}${r.detail ? `（${r.detail}）` : ''}`),
  '',
];
const outDir = path.join(here, 'results-browser');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'results-stage5-summary.md'), lines.join('\n'));
console.log(lines.join('\n'));
await browser.close();
server.close();
process.exit(pass === results.length ? 0 : 1);
