/* 実際のSTAGE5画面・議事録APIと隔離DBを使う。認証、AI応答、ブラウザ音声認識結果は検証用。 */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';

const { server, state, port } = await startServer(0, { planApi: true, meetings: true, twoProjects: true, started: true });
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const external = [];
await context.route('**/*', (route) => {
  if (route.request().url().startsWith(base)) return route.continue();
  external.push(route.request().url());
  return route.abort();
});
await context.addInitScript(() => {
  window.SpeechRecognition = class {
    start() { window.testRecognition = this; }
    abort() {}
  };
});
const projectA = '既存顧客の保守契約更新';
const projectB = '新規顧客開拓';
const page = await context.newPage();
page.on('dialog', (dialog) => dialog.accept());
page.on('pageerror', (error) => external.push(error.message));
const section = page.getByRole('region', { name: 'プロジェクトミーティング' });
const button = (name) => section.getByRole('button', { name, exact: true });
const memo = section.getByRole('textbox', { name: '会議メモ', exact: true });
const mode = page.getByRole('heading', { name: 'ミーティングモード' });
const chat = page.getByPlaceholder('質問を入力してください');
const composer = page.getByRole('textbox', { name: '会議メモへの追記' });

async function selectProject(name) {
  await page.locator(`[role=button][aria-label*="${name}"]`).first().dispatchEvent('click');
  await expect(page.getByRole('heading', { name, exact: true }).last()).toBeVisible();
  await expect(button('ミーティングを始める')).toBeEnabled();
}
async function start() {
  await click(button('ミーティングを始める'));
  await expect(mode).toBeVisible();
  await expect(memo).toBeVisible();
}
async function record(text) {
  await composer.fill(text);
  await composer.press('Enter');
}
async function gate(body) {
  await fetch(`${base}/__gate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}
async function click(locator) {
  await expect(locator).toBeEnabled();
  await locator.evaluate((element) => element.click());
}
const rowCount = (table) => state.plan.env.sql(`SELECT count(*)::int AS n FROM ${table}`).then((rows) => rows[0].n);

try {
  await page.goto(`${base}/exec?path=/execution`);
  await selectProject(projectA);
  await expect(chat).toBeEnabled();
  await expect(page.getByText('ここでの相談は、あなたの許可なく社内に共有されません。', { exact: true })).toBeVisible();
  await chat.fill('会議メモ：個人的な悩みについて相談');
  await chat.press('Enter');
  await expect.poll(() => state.asks.length).toBe(1);
  await start();
  await expect(page.getByText('話し合った内容を、音声または文字で伝えてください。会議メモに記録していきます。')).toBeVisible();
  await record('顧客の声を集めた');
  await click(page.getByRole('button', { name: '音声で入力' }));
  await page.evaluate(() => {
    if (window.testRecognition.continuous) throw new Error('連続録音になっている');
    window.testRecognition.onresult({ results: [[{ transcript: '営業部が月末までに確認する' }]] });
  });
  await expect(page.getByRole('button', { name: '音声で入力' })).toBeEnabled();
  await expect(memo).toHaveValue('顧客の声を集めた\n営業部が月末までに確認する');
  await memo.fill((await memo.inputValue()) + '\nA案を採用した');
  assert.equal(state.asks.length, 1);
  assert.equal(await rowCount('stage5_project_meetings'), 0);

  const generateUrl = '**/api/stage5/project-meetings/generate';
  const fail = (route) => route.fulfill({ status: 502, json: { error: 'generation_failed' } });
  await page.route(generateUrl, fail);
  await click(button('ミーティング終了・議事録作成'));
  await expect(mode).toHaveCount(0);
  await expect(section.getByRole('alert')).toContainText('会議メモは残っています');
  await expect(memo).toHaveValue(/A案を採用した/);
  await page.unroute(generateUrl, fail);
  await click(button('議事録を作成する'));
  await expect(section.getByRole('textbox', { name: '進捗・課題' })).toHaveValue(/反映（3行）/);
  await expect(section.getByRole('textbox', { name: '次回までにやること（担当・期限）' })).toBeVisible();
  const requests = await (await fetch(`${base}/__generate-requests`)).json();
  assert.equal(requests[0].notes, '顧客の声を集めた\n営業部が月末までに確認する\nA案を採用した');

  await section.getByRole('textbox', { name: '決定事項' }).fill('編集後：A案で進める');
  await click(button('下書き保存'));
  await expect(section.getByText(/下書き保存済み/)).toBeVisible();
  await click(button('協力依頼を共有欄に下書き'));
  const share = page.getByPlaceholder('協力してほしいことを書いてください');
  await expect(share).toHaveValue(/社内の協力依頼（検証）/);
  await page.route('**/api/stage5/consult-draft', (route) => {
    assert.ok(route.request().postDataJSON().projectId);
    return route.fulfill({ json: { text: 'AIの提案：物流部に出荷見込みの共有をお願いする' } });
  });
  await chat.fill('物流部に何を協力してもらうと良いですか');
  await chat.press('Enter');
  await click(page.getByRole('button', { name: 'STAGE5に反映', exact: true }).last());
  await expect(share).toHaveValue(/社内の協力依頼（検証）[\s\S]+AIの提案：物流部に出荷見込みの共有をお願いする/);
  assert.equal(await rowCount('progress_logs'), 0);
  await share.fill((await share.inputValue()) + '\n営業部から担当者をお願いします');
  await click(page.getByRole('button', { name: '社内に共有する', exact: true }));
  await expect.poll(() => rowCount('progress_logs')).toBe(1);
  await click(button('共有先を選ぶ'));
  await click(section.getByRole('checkbox', { name: '検証ユーザー b0b0' }));
  await click(button('議事録を確定・共有'));
  await expect(section.getByText('確定済み', { exact: true })).toBeVisible();
  const [published] = await state.plan.env.sql('SELECT status, notes, minutes, participant_ids FROM stage5_project_meetings');
  assert.equal(published.status, 'published');
  assert.equal(published.notes, '');
  assert.equal(published.minutes.decisions, '編集後：A案で進める');
  assert.deepEqual(published.participant_ids, ['00000000-0000-4000-8000-00000000b0b0']);
  console.log('PASS 会議開始・文字と音声・生成失敗と再試行・下書き・編集・共有先・確定・協力依頼・通常相談の分離');

  await start();
  await record('施策Aの未保存メモ');
  await gate({ hold: true });
  await click(button('ミーティング終了・議事録作成'));
  await expect.poll(async () => (await (await fetch(`${base}/__generate-requests`)).json()).length).toBe(2);
  await selectProject(projectB);
  await expect(mode).toHaveCount(0);
  await start();
  await expect(memo).toHaveValue('');
  await record('施策Bの内容');
  await gate({ release: true });
  await expect(memo).toHaveValue('施策Bの内容');
  await click(button('下書き保存'));
  await expect(section.getByText(/下書き保存済み/)).toBeVisible();
  await click(page.getByRole('button', { name: '実行支援パネルを閉じる' }));
  await expect(mode).toHaveCount(0);
  await page.reload();
  await selectProject(projectB);
  await expect(memo).toHaveValue('施策Bの内容');
  await selectProject(projectA);
  await expect(section.getByRole('textbox', { name: '決定事項' })).toHaveValue('編集後：A案で進める');
  await click(section.getByText('議事録の履歴・下書き', { exact: true }));
  await click(section.getByRole('button', { name: /・未保存/ }));
  await expect(memo).toHaveValue('施策Aの未保存メモ');
  assert.equal(await rowCount('stage5_project_meetings'), 2);
  await start();
  await page.evaluate(() => {
    const { companyId, strategyId, departments } = window.__harnessStore.getState();
    window.testCompany = { companyId, strategyId, departments };
    window.__harnessStore.setState({ companyId: 'another-company', strategyId: 'another-strategy', departments: [] });
    window.__harnessUserStore.setState({ companyId: 'another-company' });
  });
  await expect(mode).toHaveCount(0);
  await expect(section).toHaveCount(0);
  await page.evaluate(() => {
    window.__harnessStore.setState(window.testCompany);
    window.__harnessUserStore.setState({ companyId: window.testCompany.companyId });
  });
  await selectProject(projectA);
  await click(section.getByText('議事録の履歴・下書き', { exact: true }));
  await click(section.getByRole('button', { name: /・未保存/ }));
  await start();
  await expect(memo).toHaveValue('施策Aの未保存メモ');
  await page.evaluate(() => {
    window.__harnessStore.setState({ companyId: null, strategyId: null, departments: [] });
    window.__harnessUserStore.setState({ user: null, companyId: null });
  });
  await expect(mode).toHaveCount(0);
  await expect(section).toHaveCount(0);
  console.log('PASS 施策切替中の古い生成応答、モーダル終了、会社切替、ログアウト、再読込、最新の確定版と未保存メモの復元');

  const nonOwner = await context.newPage();
  const feedbackLogs = [];
  nonOwner.on('console', (message) => {
    if (['warning', 'error'].includes(message.type())) feedbackLogs.push(message.text());
  });
  nonOwner.on('pageerror', (error) => external.push(error.message));
  await nonOwner.goto(`${base}/exec?path=/execution&uid=00000000-0000-4000-8000-00000000b0b0&role=member`);
  await nonOwner.locator(`[role=button][aria-label*="${projectA}"]`).first().dispatchEvent('click');
  const memberMeeting = nonOwner.getByRole('region', { name: 'プロジェクトミーティング' });
  await expect(memberMeeting.getByText('確定済み', { exact: true })).toBeVisible();
  const feedback = memberMeeting.getByPlaceholder('見直した方がよい点・次に活かしたい気づきを書いてください。');
  await feedback.fill('一般社員のフィードバック');
  const own = memberMeeting.locator('div.whitespace-pre-wrap').filter({ hasText: /^一般社員のフィードバック$/ }).locator('xpath=..');
  try {
    await click(memberMeeting.getByRole('button', { name: 'フィードバックを保存' }));
    await expect.poll(() => rowCount('progress_logs')).toBe(2);
  } catch (error) {
    console.error(feedbackLogs.slice(-8).join('\n'));
    throw error;
  }
  await expect(own).toBeVisible();
  await click(own.getByRole('button', { name: /操作/ }));
  await click(nonOwner.getByRole('menuitem', { name: '編集' }));
  await feedback.fill('一般社員の更新後フィードバック');
  await click(nonOwner.getByRole('button', { name: 'フィードバックを更新' }));
  const updated = memberMeeting.locator('div.whitespace-pre-wrap').filter({ hasText: /^一般社員の更新後フィードバック$/ }).locator('xpath=..');
  await expect(updated).toBeVisible();
  await click(updated.getByRole('button', { name: /操作/ }));
  nonOwner.on('dialog', (dialog) => dialog.accept());
  await click(nonOwner.getByRole('menuitem', { name: '削除' }));
  await expect(updated).toHaveCount(0);
  assert.equal(await rowCount('progress_logs'), 1);
  console.log('PASS 一般社員のフィードバック登録・編集・削除');
  assert.deepEqual(external, []);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
