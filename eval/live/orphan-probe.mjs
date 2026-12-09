// 異常終了（終了通知なし）後の OpenAI 側セッションを観測する（課金を伴う。上限を超えたら必ず終了させる）。
// 実行: node eval/live/orphan-probe.mjs <liveSessionId> [最大観測秒=180]
// キーは .env.local の OPENAI_API_KEY だけを使い、表示しない。
import fs from 'node:fs';

const [, , sessionId, maxArg] = process.argv;
if (!sessionId) throw new Error('liveSessionId を指定してください');
const MAX_OBSERVE_MS = Number(maxArg ?? 180) * 1000;
const key = fs.readFileSync('.env.local', 'utf8').split('\n').find((l) => l.startsWith('OPENAI_API_KEY='))
  .slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');

const t0 = Date.now();
const elapsed = () => Math.round((Date.now() - t0) / 1000);
const log = (...a) => console.log(`t+${String(elapsed()).padStart(3, '0')}s`, ...a);

const ws = new WebSocket(`wss://api.openai.com/v1/live/sessions/${encodeURIComponent(sessionId)}/attach`, { headers: { Authorization: `Bearer ${key}` } });
let usage = null;
let finished = false;
const finish = (result) => {
  if (finished) return;
  finished = true;
  log('RESULT', JSON.stringify(result));
  try { ws.close(); } catch { /* 閉じ済み */ }
  process.exit(0);
};

const limit = setTimeout(() => {
  log('observation limit reached; sending session.close to stop billing');
  ws.send(JSON.stringify({ type: 'session.close' }));
  setTimeout(() => finish({ endedBy: 'probe_limit_close', lastUsageSeconds: usage }), 8000);
}, MAX_OBSERVE_MS);

ws.onopen = () => log('attached: session still reachable on OpenAI side');
ws.onmessage = (event) => {
  const m = JSON.parse(String(event.data));
  if (m.type === 'session.usage.updated') {
    usage = m.usage?.seconds ?? usage;
    if (elapsed() % 30 < 2) log('usage.seconds =', usage);
  }
  if (m.type === 'session.closed') {
    clearTimeout(limit);
    finish({ endedBy: m.reason ?? 'unknown', closedAtElapsedS: elapsed(), finalUsageSeconds: m.usage?.seconds ?? null });
  }
};
ws.onerror = () => finish({ endedBy: 'not_attachable_at_probe_start_or_socket_error', closedAtElapsedS: elapsed(), lastUsageSeconds: usage });
ws.onclose = () => { if (!finished) finish({ endedBy: 'socket_closed_before_session_closed', closedAtElapsedS: elapsed(), lastUsageSeconds: usage }); };
