/* 個人プロフィールの初回案内・設定・企業切替・利用者切替・保存中の切替・招待パスを、架空のモックで確認する。
 * 実行：node eval/integration/browser/profile-flow-check.cjs（先に build-companion.js を実行しておく） */
const path = require('path');
const { chromium } = require('playwright');

const outDir = path.join(__dirname, '..', 'results-browser');
const COMPANY_A = '00000000-0000-4000-8000-00000000c0de';
const COMPANY_B = '00000000-0000-4000-8000-00000000b2b2';
const url = (page, keep) => 'file://' + path.join(outDir, page + '.html') + (keep ? '?keep' : '');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

async function newPage(browser, page, { keep = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1500 } });
  const p = await context.newPage();
  p.on('dialog', (d) => d.accept());
  await p.goto(url(page, keep));
  await p.waitForTimeout(2500);
  return p;
}

const dialogOf = (p) => p.locator('[role="dialog"][aria-labelledby="pp-intro-title"]');
const ppLog = (p) => p.evaluate(() => window.__ppLog || []);
const fetchLog = (p) => p.evaluate(() => window.__fetchLog || []);
const radio = (p, label) => p.locator('label', { hasText: label }).locator('input[type="radio"]');
const checkedCount = (p) => p.evaluate(() => document.querySelectorAll('input[type="radio"][name="positionCategory"]:checked').length);
const switchCompany = (p, companyId) => p.evaluate((cid) => window.__userStore.setState({ companyId: cid }), companyId);
const switchUser = (p, userId) => p.evaluate((uid) => window.__userStore.setState({ user: { id: uid, email: uid + '@example.invalid' } }), userId);

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    // 1) 初回表示と登録。登録後は再読み込みしても表示されない
    {
      const p = await newPage(browser, 'pp-first');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      const shown = (await dialogOf(p).count()) > 0;
      check('初回：招待後の初回に自己紹介画面が出る', shown);
      const intro = shown ? await dialogOf(p).innerText() : '';
      check('初回：利用目的と保存する情報を説明している', intro.includes('保存する情報') && intro.includes('利用目的'));
      check('初回：個人的な相談を入力する画面ではない旨がある', intro.includes('個人的な相談内容は入力・保存しません'));
      await radio(p, '現場社員・専門職').check();
      await p.locator('button', { hasText: 'コンサルティングを始める' }).click();
      await dialogOf(p).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      const log = await ppLog(p);
      const put = log.find((l) => l.method === 'PUT');
      check('登録：保存は所属企業ごとに行われる', put && put.body && put.body.companyId === COMPANY_A && put.body.positionCategory === 'field_staff', JSON.stringify(put));
      await p.goto(url('pp-first', true));
      await p.waitForTimeout(3000);
      check('登録後：再読み込みしても自己紹介画面が出ない', (await dialogOf(p).count()) === 0);
      await p.context().close();
    }

    // 2) スキップ：通常利用でき、再読み込みで繰り返さない。保存は行わない
    {
      const p = await newPage(browser, 'pp-first');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await p.locator('button', { hasText: '後で設定する' }).click();
      await dialogOf(p).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      check('スキップ：画面を閉じられ、通常の画面が使える', (await dialogOf(p).count()) === 0);
      const before = (await ppLog(p)).filter((l) => l.method === 'PUT').length;
      await p.goto(url('pp-first', true));
      await p.waitForTimeout(3000);
      check('スキップ後：再読み込みしても繰り返し表示されない', (await dialogOf(p).count()) === 0);
      check('スキップ：保存は行われない', (await ppLog(p)).filter((l) => l.method === 'PUT').length === before);
      await p.context().close();
    }

    // 3) 設定画面：変更・この企業の消去・全企業分の消去（他利用者の行は消さない）
    {
      const p = await newPage(browser, 'pp-first');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await radio(p, '現場社員・専門職').check();
      await p.locator('button', { hasText: 'コンサルティングを始める' }).click();
      await dialogOf(p).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      await p.goto(url('pp-account', true));
      await p.waitForTimeout(3000);
      check('設定：登録した内容が表示される', await radio(p, '現場社員・専門職').isChecked());
      await p.locator('#pp-job-title').fill('営業担当');
      await p.locator('button', { hasText: '変更を保存' }).click();
      await p.waitForTimeout(1500);
      const put = (await ppLog(p)).filter((l) => l.method === 'PUT').pop();
      check('設定：変更を保存できる', put && put.body && put.body.jobTitle === '営業担当', JSON.stringify(put));
      await p.locator('button', { hasText: 'この企業の個人プロフィールを消去' }).click();
      await p.waitForTimeout(1500);
      const del = (await ppLog(p)).filter((l) => l.method === 'DELETE').pop();
      check('設定：この企業の内容を消去できる', del && del.url.includes('companyId=' + COMPANY_A), JSON.stringify(del));
      check('設定：消去後はフォームが空になる', (await checkedCount(p)) === 0);

      await p.evaluate(() => {
        const store = JSON.parse(localStorage.getItem('mockPP') || '{}');
        store['u-mock:00000000-0000-4000-8000-00000000b2b2'] = { positionCategory: 'executive', jobTitle: null, responsibilities: null, consultingStyle: 'auto' };
        store['u-other:00000000-0000-4000-8000-00000000c0de'] = { positionCategory: 'other', jobTitle: null, responsibilities: null, consultingStyle: 'auto' };
        localStorage.setItem('mockPP', JSON.stringify(store));
      });
      await p.locator('button', { hasText: '個人プロフィールをすべて消去' }).click();
      await p.waitForTimeout(1500);
      const all = (await ppLog(p)).filter((l) => l.method === 'DELETE' && l.url.includes('scope=all')).pop();
      const remaining = await p.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('mockPP') || '{}')));
      check('全企業分の消去：本人の他社分も消え、他の利用者の行は残る', all && remaining.length === 1 && remaining[0] === 'u-other:' + COMPANY_A, JSON.stringify(remaining));
      check('全企業分の消去：内容は画面に出ず、件数だけが出る', (await p.locator('text=件消去しました').count()) > 0);
      await p.context().close();
    }

    // 4) 企業切替・利用者切替：表示中のフォームと、別企業・別利用者のプロフィールを混ぜない
    {
      const p = await newPage(browser, 'pp-first');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await radio(p, '部門責任者・管理職').check();
      await p.locator('button', { hasText: 'コンサルティングを始める' }).click();
      await dialogOf(p).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      await switchCompany(p, COMPANY_B);
      await dialogOf(p).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      check('企業切替：別企業ではまだ未登録なので自己紹介画面が出る', (await dialogOf(p).count()) > 0);
      check('企業切替：前の企業の入力内容が残らない', (await checkedCount(p)) === 0);
      await switchCompany(p, COMPANY_A);
      await p.waitForTimeout(1500);
      check('企業切替：登録済みの企業に戻ると、自己紹介画面は出ない', (await dialogOf(p).count()) === 0);
      await switchUser(p, 'u-other');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      check('利用者切替：別の利用者には、その利用者の登録状況で判断される（前の利用者の内容は出ない）', (await dialogOf(p).count()) > 0 && (await checkedCount(p)) === 0);
      await p.context().close();
    }

    // 5) 保存中に企業を切り替えても、保存は開始時の企業に行われ、別企業の画面に残らない
    {
      const p = await newPage(browser, 'pp-first');
      await dialogOf(p).waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await p.evaluate(() => {
        window.__ppDelay = 1500;
      });
      await radio(p, '現場社員・専門職').check();
      await p.locator('button', { hasText: 'コンサルティングを始める' }).click();
      await switchCompany(p, COMPANY_B);
      await p.waitForTimeout(3000);
      const puts = (await ppLog(p)).filter((l) => l.method === 'PUT');
      check('保存中の企業切替：保存は開始時の企業（A）に行われる', puts.length === 1 && puts[0].body.companyId === COMPANY_A, JSON.stringify(puts));
      const store = await p.evaluate(() => JSON.parse(localStorage.getItem('mockPP') || '{}'));
      check('保存中の企業切替：別企業（B）の保存は作られない', !Object.keys(store).some((k) => k.endsWith(COMPANY_B)), JSON.stringify(Object.keys(store)));
      check('保存中の企業切替：企業Bの画面に、企業Aの入力内容が出ない', (await checkedCount(p)) === 0);
      await p.context().close();
    }

    // 6) 招待・認証の経路では自己紹介画面を出さず、プロフィールも取得しない
    {
      const p = await newPage(browser, 'pp-invite');
      await p.waitForTimeout(3000);
      check('招待の経路：自己紹介画面は出ない', (await dialogOf(p).count()) === 0);
      check('招待の経路：プロフィールは取得しない', !(await fetchLog(p)).some((u) => u.includes('/api/personal-profile')));
      await p.context().close();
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
