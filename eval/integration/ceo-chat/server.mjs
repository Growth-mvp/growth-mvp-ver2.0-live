/* 検証用のサーバー：画面を配信し、AI応答を固定の台本で返し、テスト用の保存先を持つ。外部へは出ない。 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(here, '.build');

/* AI応答の台本（利用者の発言 → 応答）。実AIではなく、提案の出し方を固定して画面の挙動を見る */
export const SCRIPT = {
  新規商談が増えず困っています: {
    content: '新規の商談が増えないのは、大きな課題ですね。経営課題として記録しましょうか？',
    operationProposal: { op: { kind: 'stage1.issue', title: '新規商談が増えない', description: '新規の商談が増えず、困っている。' } },
  },
  なぜそれが課題なの: { content: '商談が増えないと、売上の計画に直接響くためです。' },
  営業の教育も話題になっています: { content: 'それも大事な論点ですね。' },
  今回は登録しない: { content: '承知しました。今回は登録しません。' },
  '別の相談です。売上の話をしたい': { content: '売上の見通しを整理しましょう。' },
  はい: { content: '承知しました。' },
};
const DEFAULT = { content: '承知しました。' };

export function startServer(port = 0) {
  const state = { saves: [], revision: 1, asks: [] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const readBody = async () => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    };
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(BUILD, 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/bundle.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        return res.end(fs.readFileSync(path.join(BUILD, 'bundle.js')));
      }
      if (req.method === 'POST' && url.pathname === '/api/ask-ceo-agent') {
        const body = await readBody();
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const last = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? '';
        const norm = last.replace(/[。.!！?？\s]+$/u, '').trim();
        const scriptKey = Object.keys(SCRIPT).find((k) => norm === k) ?? Object.keys(SCRIPT).find((k) => k.length >= 8 && norm.includes(k)) ?? null;
        const reply = scriptKey ? SCRIPT[scriptKey] : DEFAULT;
        state.asks.push({ last, proposalOpen: !!body.proposalOpen, script: scriptKey, at: Date.now() });
        return json(200, { content: reply.content, ...(reply.operationProposal ? { operationProposal: reply.operationProposal } : {}) });
      }
      if (req.method === 'POST' && url.pathname === '/api/ai-operations/authorize') {
        return json(200, { ok: true, revision: state.revision });
      }
      if (req.method === 'POST' && url.pathname === '/__save') {
        const body = await readBody();
        state.revision += 1;
        state.saves.push({ revision: state.revision, baseRevision: body.baseRevision, stage1Issues: body.snapshot?.stage1Issues ?? [] });
        return json(200, { ok: true, revision: state.revision });
      }
      if (req.method === 'GET' && url.pathname === '/__state') return json(200, state);
      if (req.method === 'POST' && url.pathname === '/__reset') {
        state.saves = [];
        state.asks = [];
        state.revision = 1;
        return json(200, { ok: true });
      }
      if (url.pathname.startsWith('/api/')) return json(404, { error: 'not_in_harness' });
      res.writeHead(404);
      res.end('not found');
    } catch (e) {
      json(500, { error: String(e?.message ?? e) });
    }
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}
