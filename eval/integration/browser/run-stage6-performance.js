/* STAGE6 の年度実績・営業利益の月次累計を実ブラウザで検証する（評価専用）。
 * 架空データ（stubs/stage6FlowStore.ts の performanceFixture）：販路開拓の売上は計画100万円、期間内実績80万円、期間外40万円。
 * コスト削減の営業利益は月50万円×12か月で、年度末に600万円。
 * 事前に node eval/integration/browser/build-stage6-flow.js で results-browser/ にバンドルを作る。外部への通信は遮断して数える。 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { pathToFileURL } = require('url');

const outDir = path.join(__dirname, '..', 'results-browser');
const webRoot = process.env.STAGE6_BROWSER_TEST_URL;
const PAGE_URL = webRoot
  ? new URL('stage6-perf.html', webRoot).href
  : pathToFileURL(path.join(outDir, 'stage6-perf.html')).href;

const results = [];
const external = [];
const pageErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const check = async (id, name, fn) => {
  try {
    const detail = await fn();
    results.push({ id, name, status: 'PASS', detail: detail ?? '' });
  } catch (e) {
    results.push({ id, name, status: 'FAIL', detail: String(e.message || e).split('\n')[0] });
  }
};
const expectMatch = (text, re, label) => {
  if (!re.test(text)) throw new Error(`表示にない: ${label}`);
};

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (webRoot ? u.startsWith(webRoot) : u.startsWith('file:')) return route.continue();
    external.push(u.slice(0, 140));
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 300)));
  await page.goto(PAGE_URL);
  await page.getByText('経営計画の実現見通し').first().waitFor({ timeout: 15000 });
  await sleep(800);
  const settings = page.locator('summary', { hasText: '財務計画の詳細・設定' });
  if (!(await settings.evaluate((node) => node.parentElement.open))) await settings.click();
  await sleep(400);

  const bodyText = () => page.evaluate(() => document.body.innerText);

  await check('1', '売上：年度実績1.2（120万円）、うち計画期間外0.4（40万円）、計画期間内の達成率80%', async () => {
    const t = await bodyText();
    expectMatch(t, /年度実績\s*\n?\s*1\.2/, '年度実績 1.2');
    expectMatch(t, /うち計画期間外 0\.4/, 'うち計画期間外 0.4');
    expectMatch(t, /計画期間内の達成率\s*\n?\s*80%/, '計画期間内の達成率 80%');
    expectMatch(t, /営業部計画 1\.0　実績 1\.2　達成率 80\.0%/, '年度表の行（計画1.0・実績1.2・達成率80.0%）');
    return '年度実績 1.2 / うち期間外 0.4 / 達成率 80%（年度表は 80.0%）';
  });

  await page.getByRole('tab', { name: /営業利益/ }).first().click();
  await sleep(1500);

  await check('2a', '営業利益：年度実績6.0（600万円）が年度表の実績と一致する', async () => {
    const t = await bodyText();
    expectMatch(t, /年度実績\s*\n?\s*6\.0/, '年度実績 6.0');
    expectMatch(t, /営業部計画 一部未算定のため合計できません　実績 6\.0/, '年度表（営業部）の実績 6.0');
    expectMatch(t, /全社合計（増分）\t[^\n]*\t6\.0/, '年度表（全社合計）の実績 6.0');
    return '年度実績 6.0、年度表（営業部・全社合計）の実績 6.0';
  });

  await check('2b', '営業利益の月次累計：12か月（4月〜3月）で、期末の点が6（600万円）', async () => {
    const info = await page.evaluate(() => {
      const el = document.querySelector('[aria-label="プロジェクトの月次累計推移"]');
      if (!el) return null;
      const texts = Array.from(el.querySelectorAll('text')).map((t) => t.textContent);
      return { texts, height: el.getBoundingClientRect().height };
    });
    if (!info || info.height < 100) throw new Error('月次累計グラフが描画されていない');
    const months = info.texts.filter((s) => /^\d{1,2}月$/.test(s));
    if (months.length !== 12 || months[0] !== '4月' || months[11] !== '3月') throw new Error(`月の並びが想定と違う: ${months.join(',')}`);
    const last = info.texts[info.texts.length - 1];
    if (last !== '6') throw new Error(`期末の累計ラベルが6ではない: ${last}`);
    return `12か月（4月〜3月）。期末の累計ラベル 6（百万円）＝600万円`;
  });

  await check('E1', '未処理の例外（pageerror）がない', async () => {
    if (pageErrors.length) throw new Error(pageErrors.join(' / '));
    return '未処理の例外 0件';
  });
  await check('E2', '検証ページ以外への通信を遮断する', async () => {
    if (external.length) throw new Error(`外部への通信 ${external.length}件`);
    return '外部への通信 0件（遮断）';
  });

  const summary = { total: results.length, pass: results.filter((r) => r.status === 'PASS').length, fail: results.filter((r) => r.status === 'FAIL').length, results };
  fs.writeFileSync(path.join(outDir, 'browser-results-stage6-performance.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ total: summary.total, pass: summary.pass, fail: summary.fail }));
  for (const r of results) console.log(`${r.status}  ${r.id}  ${r.name}  -- ${r.detail}`);
  await browser.close();
  process.exit(summary.fail === 0 ? 0 : 1);
})();
