// GPT-Live の実 API 検証ハーネス（課金を伴う。上限は下の LIMITS を超えない）。
// ブラウザ（Playwright）が WebRTC の offer を作り、このサーバーが OpenAI へ中継する。APIキーはサーバー側だけで使い、表示・記録しない。
// 実行: node eval/live/openai-live-smoke.mjs   （http://127.0.0.1:5199/ を Playwright で開く）
import http from 'node:http';
import fs from 'node:fs/promises';

const PORT = 5199;
const LIMITS = { maxSessions: 3, maxSessionSeconds: 60, activeUsdPerMinute: 0.05, budgetUsd: 0.25 };
const ENV_FILE = new URL('../../.env.local', import.meta.url);

async function loadApiKey() {
  const text = await fs.readFile(ENV_FILE, 'utf8');
  const line = text.split('\n').find((l) => l.startsWith('OPENAI_API_KEY='));
  if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
  return line.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
}

const API_KEY = await loadApiKey();
const sessions = new Map();
const log = (...args) => console.log(new Date().toISOString(), ...args);

const PAGE = `<!doctype html><meta charset="utf-8"><title>gpt-live smoke</title><body>
<script>
const pc = new RTCPeerConnection();
const ctx = new AudioContext();
const osc = ctx.createOscillator(); osc.frequency.value = 220;
const gain = ctx.createGain(); gain.gain.value = 0.01;
const dest = ctx.createMediaStreamDestination();
osc.connect(gain).connect(dest); osc.start();
pc.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
pc.ontrack = (e) => { const a = document.createElement('audio'); a.autoplay = true; a.srcObject = e.streams[0]; document.body.appendChild(a); };
const dc = pc.createDataChannel('oai-events');
window.events = []; window.closedEvent = null;
dc.onmessage = (e) => { const d = JSON.parse(e.data); window.events.push(d.type); if (d.type === 'session.closed') window.closedEvent = d; };
window.start = async () => {
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  const r = await fetch('/offer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sdp: offer.sdp }) });
  const j = await r.json(); if (!r.ok) return j;
  await pc.setRemoteDescription({ type: 'answer', sdp: j.sdp });
  window.sessionId = j.sessionId; window.events = []; window.closedEvent = null;
  return { ok: true, sessionId: j.sessionId };
};
window.hangup = () => new Promise((resolve) => {
  dc.send(JSON.stringify({ type: 'session.close' }));
  const t0 = Date.now();
  const check = () => { if (window.closedEvent || Date.now() - t0 > 8000) resolve({ closed: window.closedEvent, waitedMs: Date.now() - t0 }); else setTimeout(check, 100); };
  check();
});
window.state = () => ({ sessionId: window.sessionId, conn: pc.connectionState, dc: dc.readyState, events: window.events.slice(-30), closed: window.closedEvent });
</script></body>`;

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function guardNewSession() {
  if (sessions.size >= LIMITS.maxSessions) throw new Error(`セッション上限（${LIMITS.maxSessions}件）に達しました`);
}

function estimatedUsd() {
  let seconds = 0;
  for (const s of sessions.values()) seconds += s.finalSeconds ?? s.lastSeconds ?? 0;
  return Number(((seconds / 60) * LIMITS.activeUsdPerMinute).toFixed(4));
}

async function createOpenAiSession(sdp) {
  guardNewSession();
  const response = await fetch('https://api.openai.com/v1/live/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session: {
        model: 'gpt-live-1.1',
        idle_timeout_s: 30,
        wake_policy: { type: 'speech' },
        instructions: '短く相づちを打ってください。',
        delegation: { type: 'client' },
      },
      transport: { type: 'webrtc', sdp },
    }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`OpenAI 作成失敗 status=${response.status} type=${json?.error?.type ?? 'unknown'}`);
  const id = json.session?.id;
  if (!id) throw new Error('OpenAI の応答に session.id がありません');
  sessions.set(id, { createdAt: Date.now(), usageUpdates: [], closedBy: null, finalSeconds: null, lastSeconds: 0 });
  // 安全装置：上限時間を過ぎたら、サーバーから必ず終了させる
  setTimeout(() => {
    const s = sessions.get(id);
    if (s && s.finalSeconds === null && !s.autoClosing) {
      s.autoClosing = true;
      log('safety auto-close', id);
      void attachAndClose(id, 'safety_timeout').catch((e) => log('safety close error', e.message));
    }
  }, LIMITS.maxSessionSeconds * 1000).unref();
  return { id, sdp: json.transport?.sdp };
}

// Sideband WebSocket でセッションに接続し、session.close を送って session.closed を待つ
function attachAndClose(id, closedBy, { observeMs = 0 } = {}) {
  const s = sessions.get(id) ?? { usageUpdates: [] };
  return new Promise((resolve) => {
    const url = `wss://api.openai.com/v1/live/sessions/${encodeURIComponent(id)}/attach`;
    const NodeWebSocket = WebSocket;
    const socket = new NodeWebSocket(url, { headers: { Authorization: `Bearer ${API_KEY}` } });
    const seen = [];
    let closeSent = false;
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* 閉じ済み */ }
      if (s.finalSeconds === undefined || s.finalSeconds === null) s.closedBy = closedBy;
      sessions.set(id, s);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ closed: false, reason: 'timeout', seen }), observeMs + 10_000);
    const sendClose = () => { if (!closeSent) { closeSent = true; socket.send(JSON.stringify({ type: 'session.close' })); } };
    socket.onopen = () => {
      log('sideband open', closedBy);
      if (observeMs > 0) setTimeout(sendClose, observeMs); else sendClose();
    };
    socket.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      seen.push(msg.type);
      if (msg.type === 'session.usage.updated') {
        s.lastSeconds = msg.usage?.seconds ?? s.lastSeconds;
        s.usageUpdates.push({ at: Date.now(), seconds: msg.usage?.seconds });
      }
      if (msg.type === 'session.closed') {
        s.finalSeconds = msg.usage?.seconds ?? null;
        s.closedReason = msg.reason ?? null;
        finish({ closed: true, usage: msg.usage ?? null, reason: msg.reason ?? null, seen });
      }
      if (msg.type === 'error') log('sideband error event', msg.error?.type ?? 'unknown');
    };
    socket.onerror = () => finish({ closed: false, reason: 'socket_error', seen });
    socket.onclose = () => finish({ closed: false, reason: 'socket_closed', seen });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    if (req.method === 'POST' && req.url === '/offer') {
      const { sdp } = await readBody(req);
      const created = await createOpenAiSession(sdp);
      log('session created', created.id);
      return send(res, 200, { sdp: created.sdp, sessionId: created.id });
    }
    if (req.method === 'POST' && req.url === '/sideband-close') {
      const { sessionId } = await readBody(req);
      const result = await attachAndClose(sessionId, 'server_sideband');
      log('sideband close result', sessionId, result.closed, result.reason ?? '');
      return send(res, 200, { ...result, estimatedUsd: estimatedUsd() });
    }
    if (req.method === 'POST' && req.url === '/sideband-observe') {
      const { sessionId, observeMs } = await readBody(req);
      const result = await attachAndClose(sessionId, 'observe_then_close', { observeMs: Math.min(observeMs ?? 10_000, 20_000) });
      log('sideband observe result', sessionId, result.closed, result.seen.length);
      return send(res, 200, { ...result, estimatedUsd: estimatedUsd() });
    }
    if (req.method === 'GET' && req.url === '/report') {
      const list = [...sessions.entries()].map(([id, s]) => ({ id, closedBy: s.closedBy, finalSeconds: s.finalSeconds, closedReason: s.closedReason ?? null, usageUpdates: s.usageUpdates.length }));
      return send(res, 200, { sessions: list, estimatedUsd: estimatedUsd(), budgetUsd: LIMITS.budgetUsd });
    }
    send(res, 404, { error: 'not_found' });
  } catch (error) {
    log('error', error.message);
    send(res, 500, { error: error.message });
  }
});

// 正常終了・異常終了のどちらでも、開いたままのセッションを Sideband で閉じてから終了する（閉じ忘れによる課金を防ぐ）
let shuttingDown = false;
async function closeOpenSessionsAndExit(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('shutdown', reason);
  for (const [id, s] of sessions.entries()) {
    if (s.closedBy || (s.finalSeconds !== undefined && s.finalSeconds !== null)) continue;
    const result = await attachAndClose(id, `shutdown:${reason}`);
    log('closed on shutdown', id.slice(0, 22), result.closed ? `seconds=${result.usage?.seconds ?? 'n/a'}` : `not confirmed (${result.reason})`);
  }
  process.exit(0);
}
process.on('SIGINT', () => { closeOpenSessionsAndExit('SIGINT'); });
process.on('SIGTERM', () => { closeOpenSessionsAndExit('SIGTERM'); });
process.on('uncaughtException', (error) => { log('uncaught', error.message); closeOpenSessionsAndExit('uncaughtException'); });

server.listen(PORT, '127.0.0.1', () => log(`harness on http://127.0.0.1:${PORT}/ limits=${JSON.stringify(LIMITS)}`));
