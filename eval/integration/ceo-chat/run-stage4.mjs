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
  await page.goto(`${BASE}/okr?path=/okr`);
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
  check(S, '承認後に「保存しました」と出る', saved, saved ? '' : (await bodyText(page)).slice(-300).replace(/\s+/g, ' '));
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

/* ===== 場面5：採用。正式データに不足がある間は採用の案を出さず、画面の理由を、正式データの判定と一致させる。不足を解消すると、同じ依頼で承認・保存できる ===== */
{
  const S = '採用';
  const IDS_ALICE = '00000000-0000-4000-8000-00000000a11c';
  const IDS_COMPANY = '00000000-0000-4000-8000-00000000c0de';
  const STRATEGY_A = '00000000-0000-4000-8000-0000000057a1';
  const ORIGINAL = (await env.strategyRow(STRATEGY_A)).departments;
  const withoutProject = JSON.parse(JSON.stringify(ORIGINAL)).map((d) => ({
    ...d,
    projects: (Array.isArray(d.projects) ? d.projects : []).filter((p) => p.id !== projectId),
  }));
  // 不足：正式データから案件を外す（画面の案件一覧は古いまま）
  const serverJudgement = async () => {
    const row = await planRow();
    const res = await env.handle(
      new Request('http://local/api/stage4/plan-documents/transition', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer test:${IDS_ALICE}` },
        body: JSON.stringify({ companyId: IDS_COMPANY, strategyId: STRATEGY_A, projectId, expectedVersion: row.version, action: 'ADOPT' }),
      }),
    );
    const body = await res.json();
    return body.status === 'BLOCKED' ? body.blockers : [];
  };
  // 画面は案件を持ったまま開き（古い画面）、そのあと正式データから案件を外す
  const page = await freshPage();
  await env.setStrategyA(withoutProject);
  const blockers = await serverJudgement();
  await send(page, 'この計画を採用して');
  let text = await bodyText(page);
  check(S, '不足があるとき、採用の承認カードを出さず、不足の理由を示す', text.includes('まだ採用できません') && (await approveButtons(page).count()) === 0);
  check(S, '画面の不足の理由が、正式データの採用の判定と一致する', blockers.length > 0 && blockers.every((b) => text.includes(b)), blockers.join(' / '));
  check(S, '不足の間は採用されていない', (await planRow()).adoption == null);
  await page.reload();
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  await send(page, 'この計画を採用して');
  text = await bodyText(page);
  check(S, '再読み込み後も、採用の案は出ず、未採用のまま', (await approveButtons(page).count()) === 0 && (await planRow()).adoption == null);
  // 助言の依頼：採用の承認カードは出ず、通常の相談（AI）へ流れる
  const asksBefore = state.asks.length;
  await send(page, 'この計画を採用すべきか？');
  check(S, '「採用すべきか？」には、採用の承認カードが出ない', (await approveButtons(page).count()) === 0);
  check(S, '「採用すべきか？」は通常の相談として応答を求める', state.asks.length > asksBefore);
  check(S, '「採用すべきか？」で計画は変わらない', (await planRow()).adoption == null);
  // 解消：正式データを元に戻し、同じ依頼で承認・保存できる
  await env.setStrategyA(ORIGINAL);
  fs.mkdirSync(path.join(here, 'results-browser'), { recursive: true });
  fs.writeFileSync(path.join(here, 'results-browser', 'plan-fixture-adoptable.json'), JSON.stringify({ row: await planRow(), departments: ORIGINAL }, null, 2));
  await page.reload();
  await page.waitForSelector('textarea:not([disabled])', { timeout: 20000 });
  await sleep(1500);
  const editsBeforeAdopt = await editsOf();
  await send(page, 'この計画を採用して');
  const btn = approveButtons(page).first();
  const shown = await waitFor(async () => (await btn.count()) > 0, 8000);
  check(S, '不足を解消した後は、同じ依頼で採用の承認カードが出る', shown);
  if (shown) await btn.click();
  const done = await waitFor(async () => (await bodyText(page)).includes('採用しました'), 8000);
  check(S, '承認後に「採用しました」と出て、採用の記録が保存される', done && (await planRow()).adoption != null);
  check(S, '採用の操作で、計画の修正の内容は変わらない', sameJson(await editsOf(), editsBeforeAdopt));
  await send(page, 'この計画を採用して');
  check(S, '採用済みの計画は、承認カードを出さず「すでに採用されています」と返す', (await bodyText(page)).includes('すでに採用されています') && (await approveButtons(page).count()) === 0);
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
