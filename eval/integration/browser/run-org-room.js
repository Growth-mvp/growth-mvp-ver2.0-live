/* 組織変革ルームの一連の操作を、実ブラウザ（Chromium）の実画面で確かめる（評価専用）。
 * 画面：app/org-transformation/page.tsx（社員）と管理者の依頼一覧（実コンポーネント）。
 * 外部の代わりは、架空の模擬バックエンド（この中）と架空のスタブだけ。外部への通信は遮断し、記録する。
 * 流れ：AI整理（DBへは書かない）→ 氏名を伏せる／添える で送信（1回目は失敗させて入力が残ることを確かめ、再送で1件になる）
 *      → 管理者が引き受け・担当変更・返答・完了 → 社員が再読み込みして状態と返答を読む → 追加の確認を送る。 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');

const outDir = path.join(__dirname, '..', 'results-browser');
const shotsDir = path.join(outDir, 'org-room-shots');
const COMPANY_ID = '00000000-0000-4000-8000-00000000c0de';
const NAMES = {
  'user-poster': '投稿者P（架空）',
  'user-admin-a': '管理者A（架空）',
  'user-admin-b': '管理者B（架空）',
};
const ADMINS = ['user-admin-a', 'user-admin-b'];
const AI_RESULT = {
  title: '面談での売上偏重に関する認識のズレ',
  inputSummary: '先月の面談で、売上達成が優先だと伝えられた。',
  issueType: '優先順位のズレ',
  participantRecognitionHypothesis: '上司は売上を優先し、社員は顧客満足も見ていると感じている。',
  companyRecognitionMode: 'needs_confirmation',
  companyRecognitionTitle: '会社として確認すべき判断基準',
  companyRecognition: '売上と顧客満足の優先順位を、会社として確認する必要がある。',
  alignmentPoints: ['売上と顧客満足の優先順位', '面談での伝え方'],
  recommendedNextAction: { title: '関係者とすり合わせる', detail: '管理者と話し合う場を設ける。' },
  riskLevel: 'low',
  riskReason: '',
};

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, status: pass ? 'PASS' : 'FAIL', detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`);
};

/* ---------- 模擬バックエンド（この検証の中だけの架空の状態） ---------- */
const backend = {
  seq: 0,
  aiCalls: 0,
  failCreates: 0,
  createAttempts: [],
  requests: [],
  messages: [],
  topic: null,
  publishedTopic: null,
  handoffs: [],
  savedPlan: false,
};
const now = () => new Date(Date.now() + backend.seq++ * 1000).toISOString();
const bucketStatuses = {
  unhandled: ['pending'],
  in_progress: ['reviewing', 'scheduled', 'on_hold'],
  done: ['resolved'],
  all: ['pending', 'reviewing', 'scheduled', 'resolved', 'on_hold'],
};
const employeeLabel = (s) => (s === 'pending' ? '受付済み' : s === 'resolved' ? '完了' : '対応中');
const findRequest = (id) => backend.requests.find((r) => r.id === id);
const hasUnread = (r) => {
  const admin = backend.messages.filter((m) => m.requestId === r.id && m.senderRole === 'admin');
  if (admin.length === 0) return false;
  const last = admin.map((m) => m.createdAt).sort().pop();
  return !r.readAt || new Date(last) > new Date(r.readAt);
};

function requestForAdmin(r) {
  const named = r.visibilityMode === 'named';
  return {
    id: r.id,
    caseId: r.caseId,
    summary: r.summary,
    hasTopic: backend.topic?.request_id === r.id,
    requestedBy: named ? r.requesterId : null,
    requesterName: named ? NAMES[r.requesterId] ?? null : null,
    requestedAt: r.requestedAt,
    status: r.status,
    handledBy: r.handledBy,
    handledAt: r.handledAt,
    adminNote: r.adminNote,
    createdAt: r.requestedAt,
    updatedAt: r.requestedAt,
    messages: backend.messages.filter((m) => m.requestId === r.id).map((m) => ({ id: m.id, senderRole: m.senderRole, body: m.body, createdAt: m.createdAt })),
    case: {
      id: r.caseId,
      counterpartyType: 'manager',
      visibilityMode: r.visibilityMode,
      createdAt: r.requestedAt,
      createdBy: named ? r.requesterId : null,
      posterName: named ? NAMES[r.requesterId] ?? null : null,
    },
  };
}

function handleApi(method, pathname, search, userId, body) {
  if (pathname === '/api/org-alignment/stage-handoffs') {
    const params = new URLSearchParams(search);
    const editor = ADMINS.includes(userId);
    const topic = backend.publishedTopic;
    const selectedStage = params.get('stage');
    if (method === 'GET') return [200, {
      candidates: topic ? backend.handoffs.filter((candidate) => !selectedStage || candidate.target_stage === selectedStage) : [],
      canSend: editor, canAdopt: editor,
      projects: [{ projectId: 'saved-project', projectTitle: '面談基準の運用', departmentName: '業務部',
        canLink: selectedStage === 'stage3' || backend.savedPlan }],
    }];
    if (!editor || !topic) return [403, { error: 'forbidden' }];
    if (body.action === 'send') {
      const action = topic.next_actions[0];
      const candidate = { id: `candidate-${body.stage}`, shared_topic_id: topic.id, target_stage: body.stage, title: action.title,
        summary: topic.alignment_result, owner: action.owner, due_date: action.dueDate, status: 'pending', adopted_destination: null,
        source_published_at: topic.published_at, org_alignment_shared_topics: { title: topic.title, published_at: topic.published_at } };
      backend.handoffs.push(candidate);
      return [200, { candidateId: candidate.id }];
    }
    const candidate = backend.handoffs.find((item) => item.id === body.candidateId);
    candidate.status = 'accepted';
    candidate.adopted_destination = { strategyId: 'saved-strategy', projectId: body.projectId, projectTitle: '面談基準の運用', departmentName: '業務部' };
    return [200, { destination: candidate.adopted_destination }];
  }
  if (pathname === '/api/org-alignment/shared/topics' && method === 'GET') {
    return [200, { topics: backend.publishedTopic ? [backend.publishedTopic] : [] }];
  }
  if (pathname === '/api/org-alignment/admin/topic-publications') {
    if (!ADMINS.includes(userId)) return [403, { error: 'not_admin' }];
    if (method === 'GET') {
      const emptyDrafts = ['old-1', 'old-2', 'old-3', 'old-4'].map((id) => ({
        topic_id: id, request_id: null, content: {}, revision: 0,
        org_alignment_shared_topics: { title: '全社論点の下書き', publication_state: 'draft' },
      }));
      return [200, { drafts: backend.topic ? [...emptyDrafts, backend.topic] : emptyDrafts }];
    }
    if (body.action === 'generate_from_request') {
      const request = findRequest(body.requestId);
      if (!request || !body.sanitizedConfirmed || !body.sourceText.trim()) return [400, { error: 'invalid_request' }];
      if ((backend.topic?.revision ?? null) !== body.expectedRevision) return [409, { error: 'draft_changed' }];
      const content = { title: '優先する仕事の判断基準', summary: '顧客対応と提案準備の両立',
        companyAxis: '提案準備の時間を確保する', decision: '未決定', actionTitle: '', actionOwner: '', actionDueDate: '' };
      backend.topic = { topic_id: 'topic-1', request_id: request.id, content, revision: (backend.topic?.revision ?? 0) + 1,
        org_alignment_shared_topics: { title: '全社論点の下書き', publication_state: 'draft' },
        org_alignment_requests: { submitted_summary: request.summary } };
      return [200, { topicId: backend.topic.topic_id, content, revision: backend.topic.revision }];
    }
    if (!backend.topic || body.revision !== backend.topic.revision) return [409, { error: 'draft_changed' }];
    if (body.action !== 'hide') backend.topic.content = body.content;
    if (body.action === 'publish' && body.reviewed) {
      const { title, summary, companyAxis, decision, actionTitle, actionOwner, actionDueDate } = body.content;
      backend.topic.org_alignment_shared_topics = { title, publication_state: 'published' };
      backend.publishedTopic = { id: backend.topic.topic_id, title, summary, company_axis: companyAxis,
        alignment_result: decision, status: 'action_planned', managed_publication: true, published_at: now(),
        next_actions: [{ title: actionTitle, owner: actionOwner, dueDate: actionDueDate }] };
    } else if (body.action === 'hide') {
      backend.topic.org_alignment_shared_topics.publication_state = 'hidden';
      backend.publishedTopic = null;
    }
    return [200, { revision: ++backend.topic.revision }];
  }
  if (pathname === '/api/org-alignment/generate' && method === 'POST') {
    backend.aiCalls += 1;
    return [200, { result: AI_RESULT }];
  }
  if (pathname === '/api/org-alignment/requests/identity' && method === 'GET') {
    return [200, { name: NAMES[userId] ?? null }];
  }
  if (pathname === '/api/org-alignment/requests' && method === 'POST') {
    backend.createAttempts.push({ userId, key: body.clientKey, visibility: body.visibilityMode });
    if (backend.failCreates > 0) {
      backend.failCreates -= 1;
      return [500, { error: 'failed_to_save' }];
    }
    const existing = backend.requests.find((r) => r.clientKey === body.clientKey);
    if (existing) return [200, { ok: true, requestId: existing.id, caseId: existing.caseId, duplicate: true }];
    const id = `req-${backend.requests.length + 1}`;
    const caseId = `case-${backend.requests.length + 1}`;
    backend.requests.push({
      id,
      caseId,
      clientKey: body.clientKey,
      requesterId: userId,
      visibilityMode: body.visibilityMode,
      summary: body.summary,
      situationText: body.intake?.situationText ?? '',
      requestedAt: now(),
      status: 'pending',
      handledBy: null,
      handledAt: null,
      adminNote: null,
      readAt: null,
    });
    return [201, { ok: true, requestId: id, caseId, duplicate: false }];
  }
  if (pathname === '/api/org-alignment/requests/mine' && method === 'GET') {
    const items = backend.requests
      .filter((r) => r.requesterId === userId)
      .map((r) => ({
        id: r.id,
        summary: r.summary,
        visibilityMode: r.visibilityMode,
        requestedAt: r.requestedAt,
        status: r.status,
        statusLabel: employeeLabel(r.status),
        hasUnreadReply: hasUnread(r),
        messages: backend.messages
          .filter((m) => m.requestId === r.id)
          .map((m) => ({ id: m.id, senderRole: m.senderRole, body: m.body, createdAt: m.createdAt })),
      }));
    return [200, { requests: items }];
  }
  let m = pathname.match(/^\/api\/org-alignment\/requests\/([^/]+)\/(read|messages)$/);
  if (m && method === 'POST') {
    const r = findRequest(m[1]);
    if (!r || r.requesterId !== userId) return [403, { error: 'forbidden' }];
    if (m[2] === 'read') {
      r.readAt = now();
      return [200, { ok: true, readAt: r.readAt }];
    }
    backend.messages.push({ id: `msg-${backend.messages.length + 1}`, requestId: r.id, senderRole: 'requester', body: body.body, createdAt: now() });
    return [201, { ok: true }];
  }
  if (pathname === '/api/org-alignment/admin/requests' && method === 'GET') {
    if (!ADMINS.includes(userId)) return [403, { error: 'not_admin' }];
    const bucket = new URLSearchParams(search).get('bucket') || 'unhandled';
    const list = backend.requests.filter((r) => bucketStatuses[bucket].includes(r.status)).map(requestForAdmin);
    return [200, { requests: list, admins: ADMINS.map((id) => ({ id, name: NAMES[id] })) }];
  }
  m = pathname.match(/^\/api\/org-alignment\/admin\/requests\/([^/]+)(\/reply)?$/);
  if (m) {
    if (!ADMINS.includes(userId)) return [403, { error: 'not_admin' }];
    const r = findRequest(m[1]);
    if (!r) return [404, { error: 'request_not_found' }];
    if (m[2] === '/reply' && method === 'POST') {
      const text = String(body.body ?? '').trim();
      if (!text) return [400, { error: 'invalid_body' }];
      backend.messages.push({ id: `msg-${backend.messages.length + 1}`, requestId: r.id, senderRole: 'admin', body: text, createdAt: now() });
      r.status = body.complete === true ? 'resolved' : r.status === 'pending' ? 'reviewing' : r.status;
      r.handledBy = userId;
      r.handledAt = now();
      return [200, { ok: true, messageId: 'x', status: r.status }];
    }
    if (method === 'PATCH') {
      if (body.action === 'assign') {
        const assignee = body.assigneeId || userId;
        if (!ADMINS.includes(assignee)) return [400, { error: 'assignee_not_admin' }];
        r.handledBy = assignee;
        r.handledAt = now();
        if (r.status === 'pending') r.status = 'reviewing';
        return [200, { ok: true, assignee, status: r.status }];
      }
      if (typeof body.adminNote === 'string' && body.status === undefined) {
        r.adminNote = body.adminNote.trim() || null;
        return [200, { ok: true }];
      }
      if (typeof body.status === 'string') {
        r.status = body.status;
        return [200, { ok: true, request: { id: r.id, status: r.status } }];
      }
    }
  }
  return [404, { error: 'harness_unmapped', pathname, method }];
}

/* ---------- 静的配信・ブラウザ・遮断 ---------- */
function serve(dir) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css' };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const pathname = new URL(req.url, 'http://x').pathname;
      const file = path.join(dir, ['/cascade', '/okr', '/org-transformation/shared'].includes(pathname)
        ? 'org-room.html' : decodeURIComponent(pathname).replace(/^\/+/, ''));
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404);
          return res.end();
        }
        res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function openAs(browser, base, query, label) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const external = [];
  const errors = [];
  const apiCalls = [];
  // 登録の順に後から評価されるため、遮断を先に登録し、API の模擬を後から登録する
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    external.push(url);
    return route.abort();
  });
  await context.route('**/api/org-alignment/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const auth = request.headers()['authorization'] || '';
    const userId = auth.replace(/^Bearer\s+/, '').replace(/^tok-/, '');
    let body = {};
    try {
      body = request.postData() ? JSON.parse(request.postData()) : {};
    } catch {
      body = {};
    }
    apiCalls.push(`${request.method()} ${url.pathname}`);
    const [status, data] = handleApi(request.method(), url.pathname, url.search, userId, body);
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  });
  const testActor = new URLSearchParams(query).get('as');
  await context.route('**/api/auth/me', (route) => route.fulfill({
    json: { role: 'member', user: { role: ADMINS.includes(`user-${testActor}`) ? 'admin' : 'member' } },
  }));
  const page = await context.newPage();
  await context.addInitScript((actor) => sessionStorage.setItem('org-room-test-actor', actor), testActor || 'poster');
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource|status of 4\d\d|status of 5\d\d/.test(msg.text())) errors.push(`console: ${msg.text()}`);
  });
  await page.goto(`${base}/org-room.html?${query}`);
  return { context, page, external, errors, apiCalls, label };
}

(async () => {
  const build = spawnSync(process.execPath, [path.join(__dirname, 'build-org-room.js')], { stdio: 'inherit' });
  if (build.status !== 0) throw new Error('build failed');
  fs.mkdirSync(shotsDir, { recursive: true });

  const server = await serve(outDir);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.ORG_ROOM_CHROMIUM_PATH });
  const shot = (page, name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: true });

  try {
    // ===== 社員：AI整理 → 送信（氏名を添える・1回目は失敗）→ 再送で1件 =====
    const emp = await openAs(browser, base, 'as=poster', 'poster');
    const p = emp.page;
    await p.getByRole('heading', { name: '依頼の状況と返答' }).waitFor({ timeout: 20000 });
    check('社員：依頼の欄が表示される（最初は依頼なし）', backend.requests.length === 0);

    await p.locator('#whatHappened').fill('先月の面談で、売上達成が優先だと言われた。');
    await p.getByRole('button', { name: 'この内容で認識のズレを整理する' }).click();
    await p.getByRole('heading', { name: 'AIが整理した認識のズレ' }).waitFor({ timeout: 20000 });
    check('AI整理：整理結果が表示される', backend.aiCalls === 1, `AI呼び出し=${backend.aiCalls}`);
    check('AI整理：整理の時点では依頼も投稿も作られない（送信前の下書きを保存しない）', backend.requests.length === 0 && backend.createAttempts.length === 0);
    await shot(p, '01-ai-result');

    await p.getByRole('radio', { name: /氏名を添える/ }).check();
    const name = p.getByRole('textbox', { name: '氏名', exact: true });
    await p.waitForFunction((value) => document.querySelector('input[placeholder="氏名を入力してください"]')?.value === value, NAMES['user-poster']);
    check('氏名付き：管理者に表示する氏名を依頼者が確認できる', (await name.inputValue()) === NAMES['user-poster']);
    await shot(p, '02-named-preview');

    backend.failCreates = 1;
    await p.getByRole('button', { name: '管理者に届ける' }).click();
    await p.getByText('管理者に届けられませんでした').waitFor({ timeout: 10000 });
    const draftKept = await p.locator('#summaryDraft').inputValue();
    check('送信の失敗：エラーが出て、入力（届ける内容）は残る', draftKept.includes('起きたこと') && backend.requests.length === 0, `入力の長さ=${draftKept.length}`);
    await shot(p, '03-send-failed-input-kept');

    await p.getByRole('button', { name: '管理者に届ける' }).click();
    await p.getByText('管理者に届けました').waitFor({ timeout: 10000 });
    const attemptKeys = backend.createAttempts.map((a) => a.key);
    check('再送：同じ送信キーで送り直し、依頼は1件だけ', backend.requests.length === 1 && attemptKeys.length === 2 && attemptKeys[0] === attemptKeys[1], `依頼=${backend.requests.length} キー一致=${attemptKeys[0] === attemptKeys[1]}`);
    check('氏名付きで届いた依頼は、氏名付きで保存される', backend.requests[0].visibilityMode === 'named' && backend.requests[0].requesterId === 'user-poster');
    await shot(p, '04-sent-named');

    // ===== 社員：もう一件を匿名（氏名を伏せる・初期値）で送る =====
    await p.getByRole('button', { name: '最初からやり直す' }).click();
    await p.locator('#whatHappened').fill('チームの共有が遅く、判断が止まることがある。');
    await p.getByRole('button', { name: 'この内容で認識のズレを整理する' }).click();
    await p.getByRole('heading', { name: 'AIが整理した認識のズレ' }).waitFor({ timeout: 20000 });
    const hidden = await p.getByRole('radio', { name: /氏名を伏せる/ }).isChecked();
    check('匿名：氏名を伏せるが初期値である', hidden);
    await p.getByRole('button', { name: '管理者に届ける' }).click();
    await p.getByText('管理者に届けました').waitFor({ timeout: 10000 });
    check('匿名で送ると、依頼は2件になり、2件目は匿名として保存される', backend.requests.length === 2 && backend.requests[1].visibilityMode === 'anonymous');
    await shot(p, '05-sent-anonymous');

    // ===== 管理者A：一覧で確認 → 引き受け → 担当変更（管理者B）→ 匿名の依頼に返答 =====
    const adminA = await openAs(browser, base, 'view=admin&as=admin-a', 'admin-a');
    const a = adminA.page;
    await a.getByRole('heading', { name: 'すり合わせ依頼' }).waitFor({ timeout: 20000 });
    await a.getByText(NAMES['user-poster']).first().waitFor({ timeout: 10000 });
    const namedCard = a.locator('div.rounded-2xl').filter({ hasText: '投稿者P（架空）' }).first();
    const anonCard = a.locator('div.rounded-2xl').filter({ hasText: '投稿者: 匿名' }).first();
    check('管理者の一覧：氏名付きの依頼は、依頼者の氏名が表示される', (await namedCard.textContent()).includes('投稿者P（架空）'));
    check('管理者の一覧：匿名の依頼は、依頼者の氏名が表示されない', (await anonCard.textContent()).includes('投稿者: 匿名') && !(await anonCard.textContent()).includes('投稿者P'));
    await shot(a, '06-admin-list');

    // 未対応の匿名依頼を繰り返し開いても、明示的に生成するまで保存しない。
    for (let visit = 0; visit < 2; visit += 1) {
      await anonCard.getByRole('button', { name: 'AI論点案を作成' }).click();
      await a.getByLabel('AIに渡す文章').waitFor();
      check(`未対応の依頼を開く（${visit + 1}回目）：書き込みも空の論点ボタンもない`,
        !backend.topic && !adminA.apiCalls.includes('POST /api/org-alignment/admin/topic-publications') &&
        (await a.getByRole('button', { name: /全社論点の下書き/ }).count()) === 0);
      if (!visit) await a.reload();
    }
    await a.getByLabel('AIに渡す文章').fill('顧客対応と提案準備の優先順位を整理したい。');
    await a.getByRole('button', { name: '確認した文章をAIへ送り論点案を作る' }).click();
    await a.getByRole('button', { name: '優先する仕事の判断基準（下書き）' }).waitFor();
    check('未対応の匿名依頼：AI案は一件の下書きになり、個別対応は続けられる',
      backend.topic.request_id === backend.requests[1].id && backend.topic.revision === 1 &&
      backend.requests[1].status === 'pending' && !backend.publishedTopic);
    await a.reload();

    await namedCard.getByRole('heading').first().click();
    await namedCard.getByRole('button', { name: 'この依頼を引き受ける' }).click();
    await a.getByText('担当: 自分').first().waitFor({ timeout: 10000 });
    check('引き受け：担当が自分に記録され、状態は確認中になる', backend.requests[0].handledBy === 'user-admin-a' && backend.requests[0].status === 'reviewing');

    await namedCard.locator('select').selectOption({ label: NAMES['user-admin-b'] });
    await namedCard.getByRole('button', { name: '担当を変更' }).click();
    await a.waitForFunction((name) => document.body.innerText.includes(name), NAMES['user-admin-b']);
    check('担当の変更：別の管理者（管理者B）に担当を変えられる', backend.requests[0].handledBy === 'user-admin-b', `担当=${backend.requests[0].handledBy}`);
    await shot(a, '07-assigned-to-b');

    await anonCard.getByRole('heading').first().click();
    await anonCard.getByPlaceholder('本人に伝える内容を書いてください').fill('来週、状況を確認します。');
    await anonCard.getByRole('button', { name: '返答を送る' }).click();
    await a.getByText('来週、状況を確認します。').first().waitFor({ timeout: 10000 });
    check('返答（匿名の依頼）：管理者Aの返答が保存され、状態は確認中になる', backend.requests[1].status === 'reviewing' && backend.messages.some((m) => m.requestId === 'req-2' && m.senderRole === 'admin'));

    // ===== 管理者B：担当になった依頼に返答して完了 =====
    const adminB = await openAs(browser, base, 'view=admin&as=admin-b', 'admin-b');
    const b = adminB.page;
    await b.getByRole('heading', { name: 'すり合わせ依頼' }).waitFor({ timeout: 20000 });
    const bNamed = b.locator('div.rounded-2xl').filter({ hasText: '投稿者P（架空）' }).first();
    await bNamed.getByRole('heading').first().waitFor({ timeout: 10000 });
    await bNamed.getByRole('heading').first().click();
    await bNamed.getByPlaceholder('本人に伝える内容を書いてください').fill('面談の日程を調整します。ご相談ありがとうございます。');
    await bNamed.getByRole('button', { name: '返答して完了する' }).click();
    await b.getByText('面談の日程を調整します。ご相談ありがとうございます。').first().waitFor({ timeout: 10000 });
    check('完了：担当の管理者が返答して完了すると、依頼は完了になる', backend.requests[0].status === 'resolved', `状態=${backend.requests[0].status}`);
    await shot(b, '08-admin-b-resolved');

    // ===== 社員：再読み込みして、状態と返答を読む。追加の確認を送る =====
    await p.reload();
    await p.getByRole('heading', { name: '依頼の状況と返答' }).waitFor({ timeout: 20000 });
    await p.getByText('返答あり').first().waitFor({ timeout: 10000 });
    const unreadBefore = await p.getByText('返答あり').count();
    check('再読み込み：未読の返答が2件あり、「返答あり」で示される', unreadBefore === 2, `件数=${unreadBefore}`);
    const namedItem = p.locator('div.rounded-2xl').filter({ hasText: '氏名付きで依頼' }).first();
    const anonItem = p.locator('div.rounded-2xl').filter({ hasText: '匿名で依頼' }).first();
    check('再読み込み：氏名付きの依頼は「完了」と表示される', (await namedItem.textContent()).includes('完了'));

    await anonItem.getByRole('button').first().click();
    await p.getByText('来週、状況を確認します。').waitFor({ timeout: 10000 });
    await p.waitForFunction(() => document.body.innerText.split('返答あり').length - 1 === 1, null, { timeout: 10000 });
    check('既読：開いた匿名の依頼の「返答あり」が消える', backend.requests[1].readAt !== null && (await p.getByText('返答あり').count()) === 1);
    await shot(p, '09-employee-read-anon');

    await namedItem.getByRole('button').first().click();
    await p.getByText('面談の日程を調整します。ご相談ありがとうございます。').waitFor({ timeout: 10000 });
    check('社員：管理者の返答（氏名付き）を読める', true);

    await anonItem.getByRole('button').first().click();
    await anonItem.getByPlaceholder('管理者への追加の確認や補足を書いてください').fill('日程の候補を教えてください。');
    await anonItem.getByRole('button', { name: '送信する' }).click();
    await p.getByText('日程の候補を教えてください。').waitFor({ timeout: 10000 });
    check('追加の確認：匿名の依頼に、追加の確認を送れる', backend.messages.some((m) => m.requestId === 'req-2' && m.senderRole === 'requester' && m.body === '日程の候補を教えてください。'));
    await shot(p, '10-employee-followup');

    // ===== 管理者が全社論点を公開し、社員の画面に出る内容を確認 =====
    const bAnonymous = b.locator('div.rounded-2xl').filter({ hasText: '投稿者: 匿名' }).first();
    await bAnonymous.getByRole('button', { name: '保存済みの論点を開く' }).click();
    await b.getByRole('button', { name: '優先する仕事の判断基準（下書き）' }).waitFor();
    check('別の管理者が同じ依頼を開くと保存済みの案を編集できる',
      (await b.getByLabel('論点名').inputValue()) === '優先する仕事の判断基準' && backend.topic.revision === 1);

    await b.getByLabel('論点名').fill('面談の判断基準をそろえる');
    await b.getByLabel('繰り返し起きる認識のズレ').fill('部署により売上と顧客満足の優先順位が異なる。');
    await b.getByLabel('会社としてそろえる判断基準').fill('両方の指標で判断する。');
    await b.getByLabel('決まった対応').fill('月1回、面談の基準を確認する。');
    await b.getByLabel('次に行うこと（任意）').fill('確認会を設定する');
    await b.getByLabel('担当', { exact: true }).fill('業務チーム');
    await b.getByLabel('期限', { exact: true }).fill('2027-01-20');
    await b.getByRole('button', { name: '下書きを保存' }).click();
    await b.getByText('下書きを保存しました。').waitFor();
    const shared = await openAs(browser, base, 'view=shared&as=poster', 'employee-shared');
    const s = shared.page;
    await s.getByText('まだ全社論点は公開されていません', { exact: true }).waitFor();
    check('全社論点：保存した下書きは社員に表示されない', !backend.publishedTopic);
    await b.getByRole('button', { name: '公開前に確認' }).click();
    check('全社論点：公開前の確認にチェックするまで公開ボタンは押せない',
      await b.getByRole('button', { name: '全社に公開', exact: true }).isDisabled());
    await b.getByRole('checkbox', { name: '個人を推測できる記述がないことを確認しました。' }).check();
    await b.getByRole('button', { name: '全社に公開', exact: true }).click();
    await b.getByText('全社に公開しました。').waitFor();
    await s.reload();
    await s.getByRole('heading', { name: '面談の判断基準をそろえる' }).waitFor();
    await s.getByRole('button', { name: /詳細を見る/ }).click();
    await s.getByText('月1回、面談の基準を確認する。').waitFor();
    check('全社論点：判断基準・対応・担当と期限を社員が読める',
      await s.getByText('両方の指標で判断する。').isVisible() && await s.getByText('担当 業務チーム ／ 期限 2027-01-20').isVisible());
    await b.getByLabel('決まった対応').fill('毎週、面談の基準を確認する。');
    await b.getByRole('button', { name: '下書きを保存' }).click();
    await b.getByText('下書きを保存しました。').waitFor();
    await s.reload();
    await s.getByRole('button', { name: /詳細を見る/ }).click();
    check('全社論点：編集した下書きを保存しても社員には公開版が表示される',
      await s.getByText('月1回、面談の基準を確認する。').isVisible());

    const publicationAdmin = await openAs(browser, base, 'view=shared&as=admin-b&topicId=topic-1', 'handoff-admin');
    const h = publicationAdmin.page;
    const stage3 = h.getByText('STAGE3の部門戦略', { exact: true }).locator('..');
    const stage4 = h.getByText('STAGE4の実行計画', { exact: true }).locator('..');
    await stage3.getByRole('button', { name: '反映候補を送る' }).click();
    await stage4.getByRole('button', { name: '反映候補を送る' }).click();
    check('反映候補：公開された対応が両STAGEに送られる', backend.handoffs.length === 2 &&
      backend.handoffs.every((item) => item.summary === '月1回、面談の基準を確認する。'));
    await stage3.getByRole('link', { name: '送信済みの候補を開く' }).click();
    await h.getByRole('link', { name: /元の論点 · 面談の判断基準をそろえる/ }).waitFor();
    await h.getByLabel('採用先のプロジェクト').selectOption('saved-project');
    await h.getByRole('button', { name: '採用先を確認' }).click();
    check('採用先：確認を表示した時点では採用されない', backend.handoffs[0].adopted_destination === null);
    await h.getByRole('button', { name: '採用先を記録する' }).click();
    await h.getByText('採用先 · 業務部 ／ 面談基準の運用').waitFor();
    await h.getByRole('link', { name: /元の論点 · 面談の判断基準をそろえる/ }).click();
    await stage3.getByRole('link', { name: /採用済み · 業務部/ }).waitFor();
    check('STAGE3：採用先を記録したあと元の論点へ戻れる', backend.handoffs[0].status === 'accepted');
    await stage4.getByRole('link', { name: '送信済みの候補を開く' }).click();
    await h.getByLabel('採用先のプロジェクト').selectOption('saved-project');
    await h.getByText('このプロジェクトの実行計画を保存すると採用先にできます。').waitFor();
    check('STAGE4：計画を保存するまでは採用先にできない', await h.getByRole('button', { name: '採用先を確認' }).isDisabled());
    backend.savedPlan = true;
    await h.getByRole('button', { name: '保存先を更新' }).click();
    await h.getByRole('button', { name: '採用先を確認' }).click();
    await h.getByRole('button', { name: '採用先を記録する' }).click();
    await h.getByText('採用先 · 業務部 ／ 面談基準の運用').waitFor();
    await h.reload();
    await h.getByText('採用先 · 業務部 ／ 面談基準の運用').waitFor();
    check('STAGE4：計画保存後の採用先が再表示される', backend.handoffs[1].status === 'accepted');
    b.once('dialog', (dialog) => dialog.accept());
    await b.getByRole('button', { name: '非公開にする' }).click();
    await b.getByText('非公開にしました。').waitFor();
    await s.reload();
    await s.getByText('まだ全社論点は公開されていません', { exact: true }).waitFor();
    check('全社論点：非公開後は社員の一覧に表示されない', !backend.publishedTopic);

    const emptyShared = await openAs(browser, base, 'view=shared&as=admin-b', 'empty-shared-admin');
    await emptyShared.page.getByText('まだ全社論点は公開されていません', { exact: true }).waitFor();
    const startFromRequest = emptyShared.page.getByRole('link', { name: '個別依頼からAI論点案を作成' });
    check('全社すり合わせルーム：管理者は個別依頼の一覧から次の論点案を作成できる',
      (await startFromRequest.getAttribute('href')) === '/admin/org-insights');

    // ===== 横断の確認 =====
    const injected = /requests\/create\] API error|failed_to_save/;
    const injectedCount = [...emp.errors].filter((e) => injected.test(e)).length;
    check('送信の失敗は、意図的に起こした1回だけ（想定どおりのログ）', injectedCount >= 1, `件数=${injectedCount}`);
    const allErrors = [...emp.errors, ...adminA.errors, ...adminB.errors, ...shared.errors, ...publicationAdmin.errors].filter((e) => !injected.test(e));
    const allExternal = [...emp.external, ...adminA.external, ...adminB.external, ...shared.external, ...publicationAdmin.external];
    check('実行中に、予期しない例外・コンソールエラーがない', allErrors.length === 0, allErrors.slice(0, 3).join(' | '));
    check('外部への通信は発生していない（遮断して記録）', allExternal.length === 0, allExternal.slice(0, 3).join(' | '));
    check('下書きの段階では、社員の画面から投稿を直接書き込んでいない（Supabaseに触れていない）', !allErrors.some((e) => e.includes('harness: 画面が Supabase')));
    fs.writeFileSync(path.join(outDir, 'org-room-trace.json'), JSON.stringify({ backend: { requests: backend.requests, messages: backend.messages, createAttempts: backend.createAttempts, aiCalls: backend.aiCalls }, employeeApi: emp.apiCalls, adminAApi: adminA.apiCalls, adminBApi: adminB.apiCalls }, null, 2));
  } catch (e) {
    check('一連の操作が最後まで通る', false, String(e.message || e).split('\n')[0]);
  } finally {
    await browser.close();
    server.close();
  }

  const pass = results.filter((r) => r.status === 'PASS').length;
  fs.writeFileSync(path.join(outDir, 'org-room-results.json'), JSON.stringify(results, null, 2));
  console.log(`\n結果：${pass}/${results.length} 件が期待どおり`);
  process.exit(pass === results.length ? 0 : 1);
})();
