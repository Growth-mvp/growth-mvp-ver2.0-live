// 本番（専用検証企業の検証用一般社員アカウント）での GPT-Live 音声対話の確認。課金を伴う（1 セッション・短時間）。
// 前提: 一時フォルダの gptlive-prod-session.json（検証用アカウントのセッション。確認後に削除する）。
// 実行: node eval/live/prod-voice-check.mjs [秒数=20]
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const ORIGIN = 'https://growth-mvp-ver2-0-live.vercel.app';
const REF = 'yuerkbxpivdhaikrnsar';
const SPEAK_SECONDS = Number(process.argv[2] ?? 20);
const TEMP = process.env.TEMP;
const session = JSON.parse(fs.readFileSync(path.join(TEMP, 'gptlive-prod-session.json'), 'utf8'));
const WAV = path.join(TEMP, 'gptlive-question-ja.wav');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = {};

const browser = await chromium.launch({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
await context.addInitScript(({ key, value, origin }) => {
  if (location.origin === origin && !localStorage.getItem(key)) localStorage.setItem(key, value);
  window.__liveEvents = [];
  const original = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = original.call(this, label, options);
    channel.addEventListener('message', (e) => {
      try {
        const d = JSON.parse(e.data);
        window.__liveEvents.push({ type: d.type, transcript: typeof d.transcript === 'string' ? d.transcript.slice(0, 80) : undefined, delta: typeof d.delta === 'string' ? d.delta.slice(0, 40) : undefined, voice: d.session?.audio?.output?.voice, usage: d.usage?.seconds, delegation: d.delegation?.id });
      } catch { /* バイナリ等は無視 */ }
    });
    return channel;
  };
}, { key: `sb-${REF}-auth-token`, value: JSON.stringify(session), origin: ORIGIN });

const page = await context.newPage();
const liveRequests = [];
page.on('request', (r) => { if (r.url().includes('/api/live/session') && r.method() === 'POST') liveRequests.push({ url: r.url(), body: r.postData() }); });
const liveResponses = [];
page.on('response', (r) => { if (r.url().includes('/api/live/session') && r.request().method() === 'POST') liveResponses.push(r.status()); });

try {
  await page.goto(`${ORIGIN}/stage1`, { waitUntil: 'networkidle', timeout: 120_000 });
  results.signedIn = !new URL(page.url()).pathname.startsWith('/login');
  log('signed in:', results.signedIn, new URL(page.url()).pathname);
  await page.waitForTimeout(3000);
  const later = page.getByRole('button', { name: '後で設定する' }).first();
  if (await later.count()) { await later.click().catch(() => undefined); results.firstRunDialogPostponed = true; await page.waitForTimeout(1500); }
  results.liveRequestsBeforeStart = liveRequests.length;
  log('live API calls before any user action (OFF expected 0):', liveRequests.length);

  const toggle = page.locator('[aria-label="音声で話す"]').first();
  if (await toggle.count()) await toggle.click().catch(() => undefined);
  const start = page.getByRole('button', { name: 'GPT-Liveで会話を始める' }).first();
  results.startButtonVisible = await start.waitFor({ timeout: 60_000 }).then(() => true).catch(() => false);
  log('GPT-Live start button visible:', results.startButtonVisible);
  if (!results.startButtonVisible) throw new Error('GPT-Live の開始ボタンが表示されない');

  await start.click();
  await page.getByText('GPT-Liveがお話を聞いています').first().waitFor({ timeout: 90_000 });
  results.listening = true;
  log('listening; speaking the Japanese question for', SPEAK_SECONDS, 's');
  await page.waitForTimeout(SPEAK_SECONDS * 1000);

  // 同時接続（同じ利用者の2件目）は、OpenAI を呼ばずに拒否されること
  const first = liveRequests[liveRequests.length - 1];
  const sent = JSON.parse(first.body);
  const token = session.access_token;
  const second = await page.evaluate(async ({ token, body }) => {
    const r = await fetch('/api/live/session', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, requestId: crypto.randomUUID(), sdp: 'x' }) });
    return { status: r.status, body: await r.text() };
  }, { token, body: sent });
  results.secondSessionDenied = second.status === 429 && second.body.includes('concurrency_user');
  log('second session while active =>', second.status, second.body.slice(0, 60));

  // 権限の範囲外の企業（存在しない企業ID）は、OpenAI を呼ばずに拒否されること
  const outsider = await page.evaluate(async ({ token, body }) => {
    const r = await fetch('/api/live/session', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, companyId: '00000000-0000-4000-8000-00000000dead', requestId: crypto.randomUUID(), sdp: 'x' }) });
    return { status: r.status, body: await r.text() };
  }, { token, body: sent });
  results.outsiderCompanyDenied = outsider.status === 403 || outsider.status === 503;
  log('outside company =>', outsider.status, outsider.body.slice(0, 60));

  // 画面遷移で会話が続くこと
  const nav = page.locator('a[href="/stage2"]').first();
  if (await nav.count()) await nav.click().catch(() => undefined);
  await page.waitForTimeout(5000);
  results.keptAcrossStage = (await page.getByRole('button', { name: 'GPT-Liveを終了する' }).count()) > 0;
  log('still live after moving to /stage2:', results.keptAcrossStage, new URL(page.url()).pathname);

  const events = await page.evaluate(() => window.__liveEvents);
  const counts = {};
  for (const e of events) counts[e.type ?? 'raw'] = (counts[e.type ?? 'raw'] ?? 0) + 1;
  results.eventCounts = counts;
  results.userTranscripts = events.filter((e) => e.transcript && (e.type ?? '').includes('input_transcript')).map((e) => e.transcript).slice(0, 3);
  results.delegations = events.filter((e) => e.delegation).length;
  results.commentaryAppended = counts['session.commentary.appended'] ?? 0;
  log('event counts:', JSON.stringify(counts));
  log('user transcript (first):', JSON.stringify(results.userTranscripts[0] ?? null));

  await page.getByRole('button', { name: 'GPT-Liveを終了する' }).first().click();
  await page.waitForTimeout(6000);
  const after = await page.evaluate(() => window.__liveEvents);
  const closed = after.find((e) => e.type === 'session.closed');
  results.closed = closed ? { usageSeconds: closed.usage ?? null, voice: closed.voice ?? null } : null;
  results.stopped = (await page.getByRole('button', { name: 'GPT-Liveで会話を始める' }).count()) > 0;
  log('stopped:', results.stopped, 'closed event:', JSON.stringify(results.closed));
  await page.screenshot({ path: path.join(TEMP, 'gptlive-shots', 'prod-after-stop.png') }).catch(() => undefined);
} catch (error) {
  results.error = String(error.message).split('\n')[0];
  log('FAILED:', results.error);
  await page.screenshot({ path: path.join(TEMP, 'gptlive-shots', 'prod-failure.png') }).catch(() => undefined);
  process.exitCode = 1;
} finally {
  results.apiStatuses = liveResponses;
  console.log('RESULT ' + JSON.stringify(results));
  await browser.close();
}
