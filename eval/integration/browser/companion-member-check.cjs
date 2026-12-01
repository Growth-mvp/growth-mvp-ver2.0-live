/* 一般利用者（member）と管理者（admin）の積極支援の既定状態と、呼ばれた通信を、架空データのモックで確認する。
 * 実行：node eval/integration/browser/companion-member-check.cjs（先に build-companion.js を実行しておく） */
const path = require('path');
const { chromium } = require('playwright');

const outDir = path.join(__dirname, '..', 'results-browser');

async function inspect(browser, page) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const consoleErrors = [];
  p.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  await p.goto('file://' + path.join(outDir, page + '.html'));
  await p.waitForFunction(() => document.body.innerText.includes('積極支援モード') || document.body.innerText.includes('相談対応モード'), null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(2500);
  const result = await p.evaluate(() => {
    const toggle = [...document.querySelectorAll('button')].find((b) => /積極支援モード|相談対応モード/.test(b.textContent || ''));
    return {
      toggle: toggle ? toggle.textContent.trim() : null,
      pressed: toggle ? toggle.getAttribute('aria-pressed') : null,
      fetches: (window.__fetchLog || []).map((u) => u.replace(/^https?:\/\/[^/]+/, '')),
      hasCompanyProgressCard: /まずは御社の基本情報|次の一歩|次に進める/.test(document.body.innerText),
      hasRiskCard: /経営点検|担当の範囲の点検/.test(document.body.innerText),
      scopedTitle: document.body.innerText.includes('担当の範囲の点検'),
      scopedOffer: document.body.innerText.includes('一緒に整理しましょうか'),
      scopedConsultButton: [...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('担当の件を一緒に考える')),
      limitedNoteShown: document.body.innerText.includes('全社向けの点検でだけ作成します'),
      outreachShown: document.body.innerText.includes('業務のご相談'),
      outreachConsultButton: [...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('業務の改善を一緒に考える')),
    };
  });
  await p.screenshot({ path: path.join(outDir, page + '-check.png'), fullPage: false });
  await p.close();
  return { page, ...result, consoleErrors: consoleErrors.length };
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const rows = [];
  for (const page of ['companion-strategy', 'companion-member', 'companion-member-scoped']) {
    rows.push(await inspect(browser, page));
  }
  await browser.close();
  for (const r of rows) console.log(JSON.stringify(r));
})().catch((e) => {
  console.error('check failed:', e.message);
  process.exit(1);
});
