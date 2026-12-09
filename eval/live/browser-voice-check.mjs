// GROWTH SHIFT の実画面で GPT-Live の音声対話を確認する（ローカル検証環境のみ・課金を伴う）。
// 前提: verify/local-stack の Supabase と、上記の環境変数で起動した開発サーバー（http://127.0.0.1:3100）。
// マイクは Chromium の偽デバイスで、日本語の質問音声（%TEMP%\gptlive-question-ja.wav）を流す。
// 実行: node eval/live/browser-voice-check.mjs [秒数=25]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:3100';
const SPEAK_SECONDS = Number(process.argv[2] ?? 25);
const MODE = process.argv[3] ?? 'normal';
const TEMP = process.env.TEMP ?? process.env.TMPDIR ?? '.';
const WAV = path.join(TEMP, 'gptlive-question-ja.wav');
const EMAIL = process.env.LIVE_EMAIL ?? 'verify-member@verify.example.test';
const PASSWORD = fs.readFileSync(path.join(TEMP, 'gptlive-verify-pw.txt'), 'utf8').trim();
const shots = path.join(TEMP, 'gptlive-shots');
fs.mkdirSync(shots, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
await context.addInitScript(() => {
  window.__liveEvents = [];
  const original = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = original.call(this, label, options);
    channel.addEventListener('message', (e) => {
      try {
        const d = JSON.parse(e.data);
        window.__liveEvents.push({ type: d.type, transcript: typeof d.transcript === 'string' ? d.transcript.slice(0, 120) : undefined, delegation: d.delegation ? { id: d.delegation.id } : undefined, text: typeof d.delta === 'string' ? d.delta.slice(0, 60) : undefined });
      } catch { window.__liveEvents.push({ raw: String(e.data).slice(0, 40) }); }
    });
    return channel;
  };
});
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });

try {
  log('open login');
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  await page.waitForTimeout(500);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
  log('signed in ->', new URL(page.url()).pathname);

  await page.goto(`${BASE}/stage1`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  const voiceToggle = page.locator('[aria-label="音声で話す"]').first();
  if (await voiceToggle.count()) await voiceToggle.click().catch(() => undefined);

  const startButton = page.getByRole('button', { name: 'GPT-Liveで会話を始める' }).first();
  await startButton.waitFor({ timeout: 60_000 });
  log('starting GPT-Live');
  await startButton.click();

  const listening = page.getByText('GPT-Liveがお話を聞いています').first();
  await listening.waitFor({ timeout: 60_000 });
  log('listening; speaking test audio for', SPEAK_SECONDS, 's');
  await page.screenshot({ path: path.join(shots, 'live-listening.png') });
  await page.waitForTimeout(SPEAK_SECONDS * 1000);

  const transcript = await page.locator('main, body').first().innerText();
  const turns = transcript.split('\n').filter((l) => l.trim()).slice(-40);
  log('visible text (last lines):');
  turns.forEach((t) => log('  |', t.slice(0, 160)));
  await page.screenshot({ path: path.join(shots, 'live-after-speech.png') });

  const events = await page.evaluate(() => window.__liveEvents);
  const counts = {};
  for (const e of events) counts[e.type ?? 'raw'] = (counts[e.type ?? 'raw'] ?? 0) + 1;
  log('data-channel event counts:', JSON.stringify(counts));
  const spoken = events.filter((e) => e.text !== undefined).map((e) => e.text).join('');
  log('assistant spoken transcript (deltas, first 200 chars):', spoken.slice(0, 200));
  events.filter((e) => e.transcript || e.delegation || (e.type ?? '').includes('error')).slice(0, 25).forEach((e) => log('  event', JSON.stringify(e)));
  const liveKept = async (label) => {
    const on = await page.getByRole('button', { name: 'GPT-Liveを終了する' }).count();
    log('check', label, 'live still on =', on > 0, 'url =', new URL(page.url()).pathname);
    return on > 0;
  };
  if (MODE === 'crash') {
    log('crash mode: closing the browser without pressing stop');
    await page.waitForTimeout(3000);
    await browser.close().catch(() => undefined);
    process.exit(0);
  }
  const navLink = page.locator('a[href="/stage2"]').first();
  if (await navLink.count()) {
    await navLink.click().catch(() => undefined);
    await page.waitForTimeout(4000);
  }
  await liveKept('after moving to /stage2');
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(2000);
  await liveKept('after shrinking below the dock width (1000px)');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(2000);
  await liveKept('after restoring the dock width (1440px)');
  log('stopping GPT-Live');
  await page.getByRole('button', { name: 'GPT-Liveを終了する' }).first().click();
  await page.waitForTimeout(5000);
  const status = await page.getByText('GPT-Liveの接続に失敗しました').count();
  log('status after stop: failed-banner=', status);
  await page.screenshot({ path: path.join(shots, 'live-stopped.png') });
} catch (error) {
  log('FAILED:', error.message.split('\n')[0]);
  await page.screenshot({ path: path.join(shots, 'live-failure.png') }).catch(() => undefined);
  process.exitCode = 1;
} finally {
  log('console errors (first 5):', consoleErrors.slice(0, 5));
  await browser.close();
}
