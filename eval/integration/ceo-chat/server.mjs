/* 検証用のサーバー：画面を配信し、AI応答を固定の台本で返し、テスト用の保存先を持つ。
 * 計画書のAPIは隔離DB（PGlite）の環境へ流す。外部へは出ない。 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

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

const COMPANY_A = '00000000-0000-4000-8000-00000000c0de';
const IDS_ALICE = '00000000-0000-4000-8000-00000000a11c';
const IDS_BOB = '00000000-0000-4000-8000-00000000b0b0';
const IDS_MANAGER = '00000000-0000-4000-8000-00000000d00d';
const STRATEGY_A = '00000000-0000-4000-8000-0000000057a1';

export async function startServer(port = 0, opts = {}) {
  const state = { saves: [], revision: 1, asks: [], plan: null };
  if (opts.planApi) {
    const mod = await import(pathToFileURL(path.join(BUILD, 'plan-api.mjs')).href);
    state.plan = await mod.startPlanApi({ started: opts.started === true, twoProjects: opts.twoProjects === true });
  }
  let meetingApi = null;
  if (opts.meetings && state.plan) {
    const { createRequire } = await import('module');
    const req = createRequire(import.meta.url);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://harness.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'harness-service-key';
    meetingApi = req(path.join(BUILD, 'harness-api.cjs'));
    await meetingApi.prepareDb(state.plan.env.sql, [IDS_ALICE, IDS_BOB, IDS_MANAGER]);
    meetingApi.initHarnessApi(state.plan.env.sql);
  }
  // 画面の店舗は、隔離DBの現在の内容から作る（案件は、計画の案件の1件だけ。再読み込みで保存後の値が見える）
  const storeDepartmentsNow = async () => {
    if (!state.plan) return [];
    const { departments } = await state.plan.env.strategyRow(STRATEGY_A);
    const depts = Array.isArray(departments) ? departments : [];
    const dept = depts.find((d) => (Array.isArray(d.projects) ? d.projects : []).some((p) => p.id === state.plan.projectId));
    if (!dept) return [];
    return [{ ...dept, projects: dept.projects.filter((p) => state.plan.visibleIds.includes(p.id)) }];
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const rawBody = async () => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      return Buffer.concat(chunks);
    };
    const readBody = async () => {
      const buf = await rawBody();
      return buf.length ? JSON.parse(buf.toString('utf8')) : {};
    };
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/okr' || url.pathname === '/stage2')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(BUILD, 'index.html')));
      }
      if (req.method === 'GET' && (url.pathname === '/exec' || url.pathname === '/exec.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(BUILD, 'exec.html')));
      }
      if (req.method === 'GET' && url.pathname === '/exec.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        return res.end(fs.readFileSync(path.join(BUILD, 'exec.js')));
      }
      if (req.method === 'GET' && (url.pathname === '/home' || url.pathname === '/home.html')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(BUILD, 'home.html')));
      }
      if (req.method === 'GET' && url.pathname === '/home.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        return res.end(fs.readFileSync(path.join(BUILD, 'home.js')));
      }
      if (req.method === 'POST' && url.pathname === '/__sb' && meetingApi) {
        const body = await readBody();
        return json(200, await meetingApi.handleSupabase(body));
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
        const body = await readBody();
        const uid = String(req.headers.authorization ?? '').replace(/^Bearer test:/, '');
        if (body.operation === 'stage5.kr' && state.plan) {
          const check = await state.plan.authorize({ userId: uid, companyId: body.companyId, strategyId: body.strategyId, projectId: body.projectId, asOfYm: body.asOf });
          if (!check.ok) return json(403, { error: 'forbidden', reason: check.reason });
        }
        return json(200, { ok: true, revision: state.revision });
      }
      if ((url.pathname.startsWith('/api/stage5/project-meetings') || url.pathname === '/api/stage5/execution-summary') && meetingApi) {
        const buf = await rawBody();
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const request = new Request(url.toString(), {
          method: req.method,
          headers,
          body: req.method !== 'GET' && req.method !== 'HEAD' && buf.length ? buf : undefined,
        });
        const out = await meetingApi.handleMeetingApi(request);
        if (out) {
          res.writeHead(out.status, { 'content-type': out.headers.get('content-type') ?? 'application/json' });
          return res.end(Buffer.from(await out.arrayBuffer()));
        }
      }
      if (req.method === 'POST' && url.pathname === '/__gate') {
        const body = await readBody();
        if (body.release) return json(200, { released: meetingApi.releaseGenerate() });
        meetingApi.setGenerateHold(body.hold === true);
        return json(200, { hold: body.hold === true });
      }
      if (req.method === 'GET' && url.pathname === '/__generate-requests') {
        return json(200, meetingApi ? meetingApi.generateRequests() : []);
      }
      if (url.pathname.startsWith('/api/stage4/') && state.plan) {
        const buf = await rawBody();
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const request = new Request(url.toString(), {
          method: req.method,
          headers,
          body: req.method !== 'GET' && req.method !== 'HEAD' && buf.length ? buf : undefined,
        });
        const out = await state.plan.env.handle(request);
        res.writeHead(out.status, { 'content-type': out.headers.get('content-type') ?? 'application/json' });
        return res.end(Buffer.from(await out.arrayBuffer()));
      }
      if (req.method === 'GET' && url.pathname === '/__config') {
        return json(200, {
          companyId: COMPANY_A,
          strategyId: STRATEGY_A,
          departments: await storeDepartmentsNow(),
        });
      }
      if (req.method === 'GET' && url.pathname === '/__strategy') {
        const r = await state.plan.env.strategyRow(STRATEGY_A);
        return json(200, { row: { id: STRATEGY_A, revision: Number(r.revision), departments: r.departments } });
      }
      if (req.method === 'POST' && url.pathname === '/__strategy/write') {
        const body = await readBody();
        const rows = await state.plan.env.sql(
          'update strategy_data set departments = $1::jsonb, revision = revision + 1 where id = $2 and revision = $3 returning revision',
          [JSON.stringify(body.departments), body.rowId, body.expectedRevision],
        );
        if (rows.length === 0) return json(409, { error: 'revision_conflict' });
        const r = await state.plan.env.strategyRow(STRATEGY_A);
        return json(200, { row: { id: STRATEGY_A, revision: Number(rows[0].revision), departments: r.departments } });
      }
      if (req.method === 'GET' && url.pathname === '/__plans') {
        const rows = state.plan ? await state.plan.env.planRows() : [];
        return json(200, rows.map((r) => ({ project_id: r.project_id, version: r.version, user_edits: r.user_edits, ai_draft: r.ai_draft })));
      }
      if (req.method === 'POST' && url.pathname === '/__save') {
        const body = await readBody();
        state.revision += 1;
        state.saves.push({ revision: state.revision, baseRevision: body.baseRevision, stage1Issues: body.snapshot?.stage1Issues ?? [] });
        return json(200, { ok: true, revision: state.revision });
      }
      if (req.method === 'GET' && url.pathname === '/__state') return json(200, state.plan ? { ...state, plan: undefined } : state);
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
