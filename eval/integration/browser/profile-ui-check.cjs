/* 個人プロフィールの初回案内と設定画面の見た目を、PC・タブレット・スマートフォン相当の幅で確認する（架空のモック）。
 * 実行：node eval/integration/browser/profile-ui-check.cjs（先に build-companion.js を実行しておく） */
const path = require('path');
const { chromium } = require('playwright');

const outDir = path.join(__dirname, '..', 'results-browser');
const url = (page, keep) => 'file://' + path.join(outDir, page + '.html') + (keep ? '?keep' : '');
const VIEWPORTS = [
  { name: 'pc', width: 1280, height: 900 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'phone', width: 390, height: 844 },
];

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

async function open(browser, vp, page, { keep = false } = {}) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const p = await context.newPage();
  p.on('dialog', (d) => d.accept());
  await p.goto(url(page, keep));
  await p.waitForTimeout(2500);
  return p;
}

const dialog = (p) => p.locator('[role="dialog"][aria-labelledby="pp-intro-title"]');

async function measure(p) {
  return p.evaluate(() => {
    const d = document.querySelector('[role="dialog"][aria-labelledby="pp-intro-title"]');
    if (!d) return null;
    const r = d.getBoundingClientRect();
    const radios = [...d.querySelectorAll('input[type="radio"]')].map((el) => {
      const b = el.getBoundingClientRect();
      return { w: Math.round(b.width), h: Math.round(b.height) };
    });
    const cards = [...d.querySelectorAll('label')].filter((l) => l.querySelector('input[name="positionCategory"]'));
    const cardRows = new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top))).size;
    const scroller = [...d.querySelectorAll('div')].find((el) => el.className && String(el.className).includes('overflow-y-auto'));
    const submit = [...d.querySelectorAll('button[type="submit"]')][0];
    const sb = submit ? submit.getBoundingClientRect() : null;
    return {
      dialogW: Math.round(r.width),
      dialogH: Math.round(r.height),
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      radioSizes: [...new Set(radios.map((x) => `${x.w}x${x.h}`))],
      cardCount: cards.length,
      cardRows,
      scrollerNeedsScroll: scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : false,
      submitVisible: sb ? sb.bottom <= window.innerHeight && sb.top >= 0 : false,
      submitBottom: sb ? Math.round(sb.bottom) : null,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const vp of VIEWPORTS) {
      // 初回表示
      const p = await open(browser, vp, 'pp-first');
      await dialog(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      const m = await measure(p);
      await p.screenshot({ path: path.join(outDir, `profile-intro-${vp.name}.png`), fullPage: false });
      check(`${vp.name}: 初回案内が表示される`, m !== null, JSON.stringify(m));
      if (m) {
        check(`${vp.name}: ラジオボタンは16pxの正常な大きさ`, m.radioSizes.length === 1 && m.radioSizes[0] === '16x16', JSON.stringify(m.radioSizes));
        check(`${vp.name}: 経営上の立場は6項目`, m.cardCount === 6, String(m.cardCount));
        check(`${vp.name}: 登録ボタンが画面内に見える`, m.submitVisible, `bottom=${m.submitBottom} vh=${m.viewportH}`);
        check(`${vp.name}: 横方向のはみ出しがない`, !m.horizontalOverflow);
        if (vp.name === 'pc') {
          check('pc: 横幅は680〜720px程度', m.dialogW >= 680 && m.dialogW <= 720, String(m.dialogW));
          check('pc: 立場のカードは2列（3行）', m.cardRows === 3, String(m.cardRows));
          check('pc: スクロールせずに全項目が見える', !m.scrollerNeedsScroll);
        }
        if (vp.name === 'phone') {
          check('phone: 立場のカードは1列（6行）', m.cardRows === 6, String(m.cardRows));
        }
      }
      // 選択すると、青系の枠線と背景で示される
      const first = p.locator('label', { hasText: '現場社員・専門職' });
      if ((await first.count()) > 0) {
        await first.click();
        await p.waitForTimeout(400);
        const border = await first.evaluate((el) => getComputedStyle(el).borderColor);
        const bg = await first.evaluate((el) => getComputedStyle(el).backgroundColor);
        check(`${vp.name}: 選択したカードは青系の枠線と背景`, border.includes('0, 113, 227') && bg === 'rgb(234, 243, 255)', `border=${border} bg=${bg}`);
        await p.screenshot({ path: path.join(outDir, `profile-intro-selected-${vp.name}.png`), fullPage: false });
      }
      // 後で設定する（スキップ）→ 閉じて、再読み込みでも表示されない
      const skip = p.locator('button', { hasText: '後で設定する' });
      if ((await skip.count()) > 0) {
        await skip.click();
        await dialog(p).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
        check(`${vp.name}: スキップで閉じられる`, (await dialog(p).count()) === 0);
      }
      await p.context().close();

      // 設定画面（既存ユーザーが後から変更する画面）
      const reg = await open(browser, vp, 'pp-first');
      await dialog(reg).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await reg.locator('label', { hasText: '部門責任者・管理職' }).click();
      await reg.locator('button', { hasText: 'コンサルティングを始める' }).click();
      await dialog(reg).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      await reg.goto(url('pp-account', true));
      const a = reg;
      await a.waitForTimeout(1500);
      check(`${vp.name}: 登録済みの内容が設定画面に出る`, await a.locator('input[name="positionCategory"]:checked').count().then((n) => n === 1));
      const radios = await a.evaluate(() =>
        [...document.querySelectorAll('input[type="radio"]')].map((el) => {
          const b = el.getBoundingClientRect();
          return `${Math.round(b.width)}x${Math.round(b.height)}`;
        }),
      );
      check(`${vp.name}: 設定画面のラジオボタンも正常な大きさ`, radios.length > 0 && radios.every((x) => x === '16x16'), JSON.stringify([...new Set(radios)]));
      await a.screenshot({ path: path.join(outDir, `profile-account-${vp.name}.png`), fullPage: true });
      await a.context().close();
    }
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  [${r.detail}]`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error('check failed:', e.message);
  process.exit(1);
});
