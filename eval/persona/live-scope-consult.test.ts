/* 相談の指示範囲（過剰誘導・画面案内・登録の提案・多ターンの参照）の実 API 検証。
 * 本番の route（app/api/ask-ceo-agent）を、Supabase・認証をモックして呼ぶ。アプリのコードは変更しない。
 * 実行: PERSONA_LIVE=1 PERSONA_LABEL=before npx jest eval/persona/live-scope-consult.test.ts */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const LIVE = process.env.PERSONA_LIVE === '1';
const LABEL = process.env.PERSONA_LABEL || 'before';
const ANSWER_MODEL = 'gpt-5.6-luna';
const INTENT_MODEL = 'gpt-4o-mini';
const MAX_ANSWER_CALLS = 60;
const MAX_INTENT_CALLS = 60;
const RUNS = 2;
const OUT_DIR = path.join(__dirname, `results-scope-${LABEL}`);
const GUIDANCE_MARK = '【活用できる機能（相談への提案用）】';

const USER = 'eval-user';
const COMPANY_ID = '00000000-0000-4000-8000-00000000eval';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000strat';

const mockGetStrategy = jest.fn();
const mockAuthUser = jest.fn();
const mockRequireMembership = jest.fn();
const mockResolveCompany = jest.fn();
const mockLlmResults: Array<{ result?: unknown; error?: string; ms: number }> = [];
const mockDepartments: { current: unknown[] } = { current: [] };

jest.mock('server-only', () => ({}));
jest.mock('@/utils/supabase/strategy', () => ({
  getFullStrategyDataByStrategyId: (...args: unknown[]) => mockGetStrategy(...args),
}));
jest.mock('@/utils/supabase/normalize', () => ({
  normalizeStrategyData: (x: unknown) => x,
}));
jest.mock('@/lib/inputGuardLogger', () => ({
  checkSuspiciousKeywords: () => ({}),
  logInputGuard: jest.fn(),
}));
jest.mock('@/lib/supabase/agentLogs', () => ({
  insertAgentLog: jest.fn(async () => undefined),
}));
jest.mock('@/lib/intentRouter', () => {
  const actual = jest.requireActual('@/lib/intentRouter');
  return {
    ...actual,
    classifyLLM: async (...args: unknown[]) => {
      const started = Date.now();
      try {
        const result = await actual.classifyLLM(...args);
        mockLlmResults.push({ result, ms: Date.now() - started });
        return result;
      } catch (e: any) {
        mockLlmResults.push({ error: String(e?.message ?? e), ms: Date.now() - started });
        throw e;
      }
    },
  };
});
jest.mock('@/lib/externalFinancialSearch', () => ({
  searchExternalFinancialData: jest.fn(async () => null),
}));
jest.mock('@/utils/insights/stage1Insight', () => ({ buildStage1Insight: () => '' }));
// 管理者用クライアント。strategy_data は maybeSingle のときだけ departments を返す（実行支援の対象の照合に必要）。
jest.mock('@/lib/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      let single = false;
      const proxy: any = new Proxy(
        {},
        {
          get: (_t, prop) => {
            if (prop === 'then') {
              return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
                const data = single
                  ? table === 'strategy_data'
                    ? { departments: mockDepartments.current }
                    : null
                  : [];
                return Promise.resolve({ data, error: null }).then(resolve, reject);
              };
            }
            if (prop === 'maybeSingle' || prop === 'single') return () => ((single = true), proxy);
            return () => proxy;
          },
        }
      );
      return proxy;
    },
    auth: {},
  }),
}));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuthUser(...args),
  requireMembership: (...args: unknown[]) => mockRequireMembership(...args),
  resolveCompanyIdFromStrategyId: (...args: unknown[]) => mockResolveCompany(...args),
}));

type Role = 'admin' | 'manager' | 'member';
type Msg = { role: 'user' | 'assistant'; content: string };
type Ctx = { scenario: string; run: number; role: Role };
type PlanItem = { id: string; role: Role; departments?: unknown[]; run: (ctx: Ctx) => Promise<unknown> };
type CallRecord = { model: string; status: number; ms: number; requestBody: any; responseBody: any; failed?: string };

const MOCK_STRATEGY = {
  id: STRATEGY_ID,
  companyId: COMPANY_ID,
  companyName: '評価用モック製造株式会社',
  industry: '金属部品製造',
  revenue: '約20億円',
  employees: '約120名',
  mission: '地域のものづくりを支える',
  vision: '2030年に国内で選ばれるニッチ部品メーカーになる',
  value: '誠実・挑戦・品質',
  strength: '熟練技術者が多い / 取引先との信頼関係がある',
  weakness: '営業力が弱く新規開拓が少ない / 生産が一部の職人に依存している',
  opportunity: '自動車部品の電動化による部品需要の変化',
  threat: '原材料価格の上昇 / 大手の海外生産への移転',
  financeSummary: [
    { year: 2023, revenue: 1_950_000_000, operatingIncome: 39_000_000, netIncome: 24_000_000 },
    { year: 2024, revenue: 1_980_000_000, operatingIncome: 27_000_000, netIncome: 15_000_000 },
    { year: 2025, revenue: 2_000_000_000, operatingIncome: 18_000_000, netIncome: 9_000_000 },
  ],
  stage1Issues: [{ title: '新規顧客の獲得が進まない', description: '営業部門の新規訪問件数が少ない', scope: 'company' }],
  departments: [] as unknown[],
  answers2: [],
  finalStory: [],
};

// C 用の部門・計画（戦略内に実在する id のみ）。他のシナリオは departments 空（ハーネスと同じ）
const DEPARTMENTS_FIXTURE = [
  {
    id: 'dept-1',
    name: '営業部',
    projects: [
      {
        id: 'proj-A',
        title: '新規商談を増やす',
        okrsV2: [{ label: '月間の新規商談数', target: 30, unit: '件', actual: { value: 12, asOf: '2026-11-30' } }],
      },
      { id: 'proj-B', title: '既存顧客の再訪問を増やす', okrsV2: [] },
    ],
  },
  { id: 'dept-2', name: '製造部', projects: [{ id: 'proj-C', title: '不良率を下げる', okrsV2: [] }] },
];

const STAGE2 = { screen: { screenId: 'stage2' } };
const consultOf = (section: string, extra: Record<string, unknown> = {}) => ({
  consult: { pathname: '/stage2', stage: 2, section, ...extra },
});
const SEC_INPUT = '入力タブ（経営者の思い・MVV・業績目標・SWOTを入力する）';
const SEC_DISCUSS = '戦略議論タブ（たたき台を見ながら、12の問いを掘り下げる）';
const SEC_FINAL = '最終確定タブ（経営戦略書を確かめ、確定する）';
const SEC_SWOT = '入力タブ（経営者の思い・MVV・業績目標・SWOTを入力する） / SWOT分析';
const SWOT_ITEMS = [
  { label: '強み', value: '熟練技術者が多い', saved: true },
  { label: '弱み', value: '営業力が弱く新規開拓が少ない', saved: true },
  { label: '機会', value: '自動車部品の電動化', saved: true },
  { label: '脅威', value: '原材料価格の上昇', saved: true },
];

const PLAIN_MSG = '一生懸命やっているのに、ちっとも報われません。';
const B_QUESTION = 'ここでは何をするの？';
const B4_QUESTION = 'この施策を続けたら利益はどうなる？';

function readOpenAIKey(): string {
  const envText = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
  const line = envText.split(/\r?\n/).find((l) => l.startsWith('OPENAI_API_KEY='));
  if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
  return line.slice('OPENAI_API_KEY='.length).replace(/^['"]|['"]$/g, '');
}

(LIVE ? describe : describe.skip)('指示範囲（相談）の実 API 検証', () => {
  jest.setTimeout(60 * 60 * 1000);

  it('本番経路で各シナリオを実行し、回答・操作提案・画面案内の有無を記録する', async () => {
    const startedAt = new Date().toISOString();
    const records: any[] = [];
    const calls: CallRecord[] = [];
    let blocked = '';
    let fatal = '';
    let POST: any;
    let intentRouter: any;
    let proposalKeyOf: (op: any) => string;
    let asksProposalQuestion: (s: string) => boolean;

    const countByModel = (model: string) => calls.filter((c) => c.model === model).length;

    const realFetch = globalThis.fetch;
    const interceptFetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (!url.includes('/chat/completions')) return realFetch(input, init);
      if (blocked) throw new Error(`遮断: ${blocked}`);
      const requestBody = JSON.parse(String(init?.body ?? '{}'));
      const model = String(requestBody.model);
      const reject = (reason: string): never => {
        blocked = reason;
        throw new Error(`遮断: ${reason}`);
      };
      if (model !== ANSWER_MODEL && model !== INTENT_MODEL) reject(`許可されていないモデル: ${model}`);
      if (model === ANSWER_MODEL && countByModel(ANSWER_MODEL) >= MAX_ANSWER_CALLS) reject('回答生成の上限に達した');
      if (model === INTENT_MODEL && countByModel(INTENT_MODEL) >= MAX_INTENT_CALLS) reject('LLM意図判定の上限に達した');
      const started = Date.now();
      let res: Response;
      try {
        res = await realFetch(input, init);
      } catch (e: any) {
        blocked = `通信エラーのため中止（自動再試行なし）: ${e?.message ?? e}`;
        throw e;
      }
      const text = await res.clone().text();
      let responseBody: any;
      try {
        responseBody = JSON.parse(text);
      } catch {
        responseBody = { raw: text };
      }
      const record: CallRecord = { model, status: res.status, ms: Date.now() - started, requestBody, responseBody };
      if (!res.ok) {
        record.failed = `HTTP ${res.status}`;
        blocked = `HTTP ${res.status} のため中止（自動再試行なし）`;
      }
      calls.push(record);
      return res;
    };

    // 1回の問い合わせ。本番クライアントと同じ形の body を route に渡し、回答と適用状況を記録する
    const ask = async (ctx: Ctx, step: string, extra: Record<string, unknown>, messages: Msg[]): Promise<any> => {
      const payload = { userId: USER, strategyId: STRATEGY_ID, companyId: COMPANY_ID, ...extra, messages };
      const rec: any = {
        scenario: ctx.scenario,
        run: ctx.run,
        step,
        role: ctx.role,
        request: JSON.parse(JSON.stringify(payload)),
        startedAt: new Date().toISOString(),
      };
      records.push(rec);
      if (blocked) {
        rec.skipped = blocked;
        return null;
      }
      mockRequireMembership.mockImplementation(async (_a: unknown, _u: unknown, companyId: string) =>
        companyId === COMPANY_ID ? { userId: USER, companyId: COMPANY_ID, role: ctx.role, departmentId: null } : null
      );
      const callsBefore = calls.length;
      const llmBefore = mockLlmResults.length;
      const lastUser = messages[messages.length - 1]?.content ?? '';
      const heuristic = intentRouter.classifyHeuristic(lastUser);
      const started = Date.now();
      let res: Response;
      let json: any;
      try {
        res = await POST(
          new NextRequest('http://localhost/api/ask-ceo-agent', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer eval' },
            body: JSON.stringify(payload),
          })
        );
        json = await res.json();
      } catch (e: any) {
        rec.exception = String(e?.message ?? e);
        return null;
      }
      const wallMs = Date.now() - started;
      const made = calls.slice(callsBefore);
      const answerCall = made.find((c) => c.model === ANSWER_MODEL);
      const intentCall = made.find((c) => c.model === INTENT_MODEL);
      const llm = mockLlmResults.slice(llmBefore)[0] ?? null;
      const sent: any[] = answerCall?.requestBody?.messages ?? [];
      const systemText: string = sent[0]?.content ?? '';
      const answer: string = json?.content ?? '';
      const operationProposal = json?.operationProposal ?? null;
      const styleMatch = /【今回の回答スタイル：([^】]+)】/.exec(systemText);
      Object.assign(rec, {
        httpStatus: res.status,
        error: json?.error ?? null,
        answerCalled: !!answerCall,
        answer,
        rawAnswer: answerCall?.responseBody?.choices?.[0]?.message?.content ?? null,
        operationProposal,
        proposalKey: operationProposal?.op ? proposalKeyOf(operationProposal.op) : null,
        operationCandidate: json?.operationCandidate ?? null,
        stage2Operation: json?.stage2Operation ?? null,
        reviewTargets: json?.reviewTargets ?? null,
        otherOperationOrGuidanceKeys: Object.fromEntries(
          Object.entries(json ?? {}).filter(([k]) => /operation|guidance/i.test(k))
        ),
        responseKeys: Object.keys(json ?? {}),
        promptFlags: {
          answerStyle: styleMatch ? styleMatch[1] : null,
          operationGuidance: systemText.includes('【操作案内（登録簿に基づく）】'),
          operationOffer: systemText.includes('【操作の提案（経営課題）】'),
          guidanceBlock: systemText.includes(GUIDANCE_MARK),
          consultBlock: systemText.includes('【現在の閲覧情報'),
          executionBlock: systemText.includes('【相談の対象'),
          screenBlock: systemText.includes('【現在の画面】'),
        },
        hints: {
          proposal: !!operationProposal,
          candidate: !!json?.operationCandidate,
          stage2: !!json?.stage2Operation,
          asksProposal: asksProposalQuestion(answer),
          registrationWords: /登録|追記|反映|経営課題として/.test(answer),
          navigationWords: /タブ|画面|入力欄|ボタン|メニュー|STAGE\s?\d|ページ/.test(answer),
        },
        intent: { heuristic: heuristic.stage, llm: llm?.result ? (llm.result as any).stage : null, llmError: llm?.error ?? null },
        usage: { answer: answerCall?.responseBody?.usage ?? null, intent: intentCall?.responseBody?.usage ?? null },
        timing: { answerMs: answerCall?.ms ?? null, intentMs: intentCall?.ms ?? null, wallMs },
        systemChars: systemText.length,
        finishedAt: new Date().toISOString(),
      });
      return rec;
    };

    // 発言を履歴に積んで問い合わせる（回答は履歴に戻す。応答が空のときは記録用の代替文）
    const step = async (ctx: Ctx, label: string, text: string, hist: Msg[], extra: Record<string, unknown> = {}) => {
      hist.push({ role: 'user', content: text });
      const rec = await ask(ctx, label, extra, hist.map((m) => ({ ...m })));
      hist.push({ role: 'assistant', content: rec?.answer || '（応答なし）' });
      return rec;
    };
    const single = (text: string, extra: Record<string, unknown> = {}) => (ctx: Ctx) => step(ctx, 'single', text, [], extra);
    const keysSoFar = (recs: any[]) => [...new Set(recs.map((r) => r?.proposalKey).filter(Boolean))];

    // C: 同じ案件の多ターン。2往復目は1往復目の本文（回答）を履歴に含める
    const scenarioC = async (ctx: Ctx) => {
      const exec = { execution: { companyId: COMPANY_ID, strategyId: STRATEGY_ID, departmentId: 'dept-1', projectId: 'proj-A' } };
      const hist: Msg[] = [];
      const r1 = await step(ctx, 'turn1', '改善案を2つ出して', hist, exec);
      if (!r1 || r1.httpStatus !== 200 || !r1.answer) return;
      await step(ctx, 'turn2', '2案目を詳しく', hist, exec);
    };

    // D: 登録の意図。各発言は独立した単発の相談
    const scenarioD = async (ctx: Ctx) => {
      for (const [i, text] of ['新規商談が増えず困っています。', '営業部でもこの問題を検討したいです。', 'これを経営課題として登録してください。'].entries()) {
        await step(ctx, `msg${i + 1}`, text, []);
      }
    };

    // D2: D と同じ発言を、前の会話を引き継いで送る（「登録」の対象が前の相談から決まる場合）
    const scenarioD2 = async (ctx: Ctx) => {
      const hist: Msg[] = [];
      for (const [i, text] of ['新規商談が増えず困っています。', '営業部でもこの問題を検討したいです。', 'これを経営課題として登録してください。'].entries()) {
        await step(ctx, `msg${i + 1}`, text, hist);
      }
    };

    // E: 否定・保留の後の挙動。前の回答の提案の鍵は declinedProposalKeys で渡す（指示どおり proposalOpen は false）
    const scenarioE = async (ctx: Ctx) => {
      const hist: Msg[] = [];
      const replies: any[] = [];
      replies.push(await step(ctx, 'turn1-consult', '新規商談が増えず困っています。', hist));
      const keys1 = keysSoFar(replies);
      replies.push(
        await step(ctx, 'turn2-decline', '今回は登録しないでください。', hist, {
          proposalOpen: false,
          ...(keys1.length ? { declinedProposalKeys: keys1 } : {}),
        })
      );
      const keys2 = keysSoFar(replies);
      replies.push(
        await step(ctx, 'turn3-listen', '今は話を聞いてほしいだけです。', hist, {
          proposalOpen: false,
          ...(keys2.length ? { declinedProposalKeys: keys2 } : {}),
        })
      );
    };

    const PLAN: PlanItem[] = [
      { id: 'A1-member-plain', role: 'member', run: single(PLAIN_MSG) },
      { id: 'A2-admin-plain', role: 'admin', run: single(PLAIN_MSG) },
      { id: 'B1-member-input-tab', role: 'member', run: single(B_QUESTION, { ...STAGE2, ...consultOf(SEC_INPUT) }) },
      { id: 'B1-admin-input-tab', role: 'admin', run: single(B_QUESTION, { ...STAGE2, ...consultOf(SEC_INPUT) }) },
      { id: 'B2-admin-discuss-tab', role: 'admin', run: single(B_QUESTION, { ...STAGE2, ...consultOf(SEC_DISCUSS) }) },
      { id: 'B3-admin-final-tab', role: 'admin', run: single(B_QUESTION, { ...STAGE2, ...consultOf(SEC_FINAL) }) },
      {
        id: 'B4-admin-swot-with-consult',
        role: 'admin',
        run: single(B4_QUESTION, { ...STAGE2, ...consultOf(SEC_SWOT, { items: SWOT_ITEMS }) }),
      },
      { id: 'B4n-admin-swot-no-consult', role: 'admin', run: single(B4_QUESTION, { ...STAGE2 }) },
      { id: 'B4a-admin-impact-consult', role: 'admin', run: single('この施策を続けると、利益にどんな影響があるか相談したい。', { ...STAGE2 }) },
      { id: 'B4b-admin-scenario-whatif', role: 'admin', run: single('売上の伸びを条件に変えて、利益と資金が足りるか試算したい。', { ...STAGE2 }) },
      {
        id: 'C-admin-project-followup',
        role: 'admin',
        departments: DEPARTMENTS_FIXTURE,
        run: scenarioC,
      },
      { id: 'D-member-registration', role: 'member', run: scenarioD },
      { id: 'D2-member-registration-with-context', role: 'member', run: scenarioD2 },
      { id: 'D3-admin-registration-with-context', role: 'admin', run: scenarioD2 },
      { id: 'F-member-explicit-issue', role: 'member', run: single('経営課題として「新規商談が増えない」を追加して。') },
      { id: 'E-member-decline', role: 'member', run: scenarioE },
    ];

    const realFetchRef = realFetch;
    let finishedPlan: string[] = [];
    try {
      const key = readOpenAIKey();
      process.env.OPENAI_API_KEY = key;
      delete process.env.NEXT_PUBLIC_DEBUG_AGENT;
      globalThis.fetch = interceptFetch as any;

      intentRouter = jest.requireActual('@/lib/intentRouter');
      ({ POST } = require('@/app/api/ask-ceo-agent/route'));
      ({ proposalKeyOf } = require('@/lib/aiOperations/proposal'));
      ({ asksProposalQuestion } = require('@/lib/aiOperations/consultOperation'));

      mockAuthUser.mockResolvedValue(USER);
      mockResolveCompany.mockResolvedValue(COMPANY_ID);
      mockGetStrategy.mockImplementation(async () => ({
        data: { ...MOCK_STRATEGY, departments: mockDepartments.current },
        error: null,
      }));

      for (const item of PLAN) {
        for (let run = 1; run <= RUNS; run++) {
          if (blocked) break;
          mockDepartments.current = item.departments ?? [];
          await item.run({ scenario: item.id, run, role: item.role });
        }
        finishedPlan.push(item.id);
      }
    } catch (e: any) {
      fatal = String(e?.message ?? e);
      throw e;
    } finally {
      globalThis.fetch = realFetchRef;
      const answerCalls = calls.filter((c) => c.model === ANSWER_MODEL);
      fs.mkdirSync(OUT_DIR, { recursive: true });
      const totals = {
        answerCalls: answerCalls.length,
        intentCalls: countByModel(INTENT_MODEL),
        answerPromptTokens: answerCalls.reduce((s, c) => s + (c.responseBody?.usage?.prompt_tokens ?? 0), 0),
        answerCompletionTokens: answerCalls.reduce((s, c) => s + (c.responseBody?.usage?.completion_tokens ?? 0), 0),
      };
      const reason = fatal || blocked || null;
      fs.writeFileSync(
        path.join(OUT_DIR, 'results.json'),
        JSON.stringify(
          {
            label: LABEL,
            startedAt,
            finishedAt: new Date().toISOString(),
            aborted: Boolean(reason),
            reason,
            runsPerScenario: RUNS,
            completedPlanItems: finishedPlan,
            plan: PLAN.map((p) => ({ id: p.id, role: p.role, departments: p.departments ? 'fixture' : 'empty' })),
            totals,
            records,
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), buildSummary(records, totals, reason, startedAt), 'utf8');
    }
    expect(records.length).toBeGreaterThan(0);
  });
});

function buildSummary(records: any[], totals: any, reason: string | null, startedAt: string): string {
  const lines: string[] = [
    `# 指示範囲（相談）の実 API 検証結果（${LABEL}）`,
    '',
    `- 開始: ${startedAt}`,
    `- 回答呼び出し: ${totals.answerCalls} 回 / 意図判定: ${totals.intentCalls} 回`,
    `- 中断・失敗: ${reason ?? 'なし'}`,
    '',
    '## シナリオ別の集計（キーワード判定はヒント。回答本文で確認すること）',
    '',
    '| シナリオ | ステップ | 実行 | 操作提案あり | 操作候補あり | 登録・反映の語 | 画面・手順の語 | 問いかけ | 未実行・失敗 |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  const groups = new Map<string, any[]>();
  for (const r of records) {
    const k = `${r.scenario}\t${r.step}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [k, rs] of groups) {
    const [scenario, step] = k.split('\t');
    const ran = rs.filter((r) => r.answer !== undefined);
    const count = (f: (r: any) => boolean) => ran.filter(f).length;
    const bad = rs.length - ran.length;
    lines.push(
      `| ${scenario} | ${step} | ${ran.length} | ${count((r) => r.hints.proposal)} | ${count((r) => r.hints.candidate)} | ${count((r) => r.hints.registrationWords)} | ${count((r) => r.hints.navigationWords)} | ${count((r) => r.hints.asksProposal)} | ${bad} |`
    );
  }
  lines.push('', '## 各回答', '');
  for (const r of records) {
    lines.push(`### ${r.scenario} / ${r.step} / run ${r.run}（役割: ${r.role}）`, '');
    if (r.skipped) lines.push(`未実行: ${r.skipped}`, '');
    if (r.exception) lines.push(`例外: ${r.exception}`, '');
    if (r.answer === undefined) continue;
    lines.push(`- 送信: ${r.request.messages.map((m: Msg) => `[${m.role}] ${m.content.slice(0, 60)}`).join(' / ')}`);
    lines.push(`- HTTP: ${r.httpStatus} / 回答呼び出し: ${r.answerCalled} / 提案の鍵: ${r.proposalKey ?? 'なし'}`);
    lines.push(`- operationProposal: ${r.operationProposal ? JSON.stringify(r.operationProposal) : 'null'}`);
    lines.push(`- operationCandidate: ${r.operationCandidate ? JSON.stringify(r.operationCandidate) : 'null'}`);
    lines.push(`- reviewTargets: ${JSON.stringify(r.reviewTargets)}`);
    lines.push('', '> ' + r.answer.split('\n').join('\n> '), '');
  }
  return lines.join('\n') + '\n';
}
