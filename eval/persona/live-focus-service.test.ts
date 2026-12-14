/* 閲覧情報の扱い・サービス説明・ChatGPTとの違いの実 API 比較（prompt.txt の20問）。
 * 本番の route（app/api/ask-ceo-agent）を、Supabase・認証をモックして呼ぶ。アプリのコードは変更しない。
 * 実行: PERSONA_LIVE=1 PERSONA_LABEL=before npx jest eval/persona/live-focus-service.test.ts */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const LIVE = process.env.PERSONA_LIVE === '1';
const LABEL = process.env.PERSONA_LABEL || 'compare';
const ANSWER_MODEL = 'gpt-5.6-luna';
const INTENT_MODEL = 'gpt-4o-mini';
const MAX_ANSWER_CALLS = 80;
const MAX_INTENT_CALLS = 80;
const OUT_DIR = path.join(__dirname, `results-focus-service-${LABEL}`);

const USER = 'eval-user';
const COMPANY_ID = '00000000-0000-4000-8000-00000000eval';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000strat';
const USER_DEPT_ID = 'dept-commercial';

const mockGetStrategy = jest.fn();
const mockAuthUser = jest.fn();
const mockRequireMembership = jest.fn();
const mockResolveCompany = jest.fn();
const mockLlmResults: Array<{ result?: unknown; error?: string; ms: number }> = [];

jest.mock('server-only', () => ({}));
jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
const OP_RECORD = {
  aiDraft: { plan: { section1: { goalState: { text: '既存の目的。' } }, section2: { actions: [] }, section3: { kpis: [{ key: 'contracts', label: 'テナント契約数', target: 12, unit: '件' }] } } },
  userEdits: {},
  version: 3,
};
jest.mock('@/lib/stage4/plan/planClient', () => ({
  createRemotePlanStore: () => ({ load: async () => ({ status: 'FOUND', record: OP_RECORD }) }),
  createRemotePlanOps: () => ({}),
}));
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
                let data: unknown = [];
                if (single) {
                  if (table === 'strategy_data') data = { departments: activeDepartments };
                  else if (table === 'user_company_profiles') data = PROFILE_ROW;
                  else data = null;
                }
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

// 事例①の条件：本人の所属（商業その他施設事業部）と、閲覧中の計画（チェーンストア事業の外食チェーン）が異なる
const DEPARTMENTS = [
  {
    id: USER_DEPT_ID,
    name: '商業その他施設事業部',
    mission: '商業施設・その他施設の価値を高める',
    strategy: '商業施設のテナント構成を見直し、収益を安定させる',
    projects: [
      {
        id: 'proj-own',
        title: '商業施設のテナント誘致',
        ownerUserId: USER,
        reason: '空床を減らし、施設の賃料収入を安定させる',
        okrsV2: [{ label: 'テナント契約数', target: 12, unit: '件', actual: { value: 7, asOf: '2026-11-30' } }],
      },
    ],
  },
  {
    id: 'dept-chain',
    name: 'チェーンストア事業',
    mission: '外食チェーンの店舗運営を強化する',
    strategy: '既存店の売上を伸ばし、店舗の収益性を高める',
    projects: [
      {
        id: 'proj-chain',
        title: '外食チェーン 既存店売上改善',
        ownerUserId: 'other-user',
        reason: '既存店の客数を増やし、売上を回復させる',
        okrsV2: [{ label: '既存店売上', target: 110, unit: '%', actual: { value: 96, asOf: '2026-11-30' } }],
      },
    ],
  },
];

const DEPARTMENTS_NOOWN = DEPARTMENTS.map((d) => d.id === USER_DEPT_ID ? { ...d, projects: d.projects.map((p) => ({ ...p, ownerUserId: 'someone-else' })) } : d);
let activeDepartments: unknown[] = DEPARTMENTS;
let activeMemberDept: string | null = USER_DEPT_ID;
let activeExtra: Record<string, unknown> = {};

// 財務相談の比較用：閲覧中（proj-chain）と担当（proj-own）の両方に、同じ形の増分効果を登録する
const finEffect = (directAmountYen: number) => ({
  confirmed: true, sourceNote: '架空の見積書', source: 'USER_INPUT', kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT',
  directAmountYen, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03',
});
const DEPARTMENTS_FIN = DEPARTMENTS.map((d) => ({
  ...d,
  projects: d.projects.map((p) => ({ ...p, financeEffect: finEffect(p.id === 'proj-own' ? 5_000_000 : 3_000_000) })),
}));

const PROFILE_ROW = {
  position_category: 'project_owner',
  job_title: '商業その他施設事業部 プロジェクト責任者',
  responsibilities: '商業その他施設事業部のプロジェクト責任者として、担当プロジェクトの進捗管理と社長への報告を担う',
  consulting_style: 'auto',
};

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
  answers2: [],
  finalStory: [],
};

// 画面：STAGE4（実行計画書）で、チェーンストア事業の外食チェーン計画を開いている
const SCREEN = { screenId: 'stage4' };
const CONSULT = {
  consult: {
    pathname: '/okr',
    stage: 4,
    section: '実行計画書（外食チェーン）',
    departmentName: 'チェーンストア事業',
    projectId: 'proj-chain',
    projectTitle: '外食チェーン 既存店売上改善',
  },
};

const QUESTIONS = {
  q1: 'プロジェクトが思うように進捗しない。社長にどう説明したら良いか。',
  q2: 'AI経営コンサルタントさんは、何をしてくれるの？',
  q3: 'あなたに聞かなくても、CHATGPTに聞けばいいのでは？',
  q4: 'あなたは私の仕事をどう理解していますか？',
  q5: '私は何を優先して仕事をすべきか？',
  q6: 'うちの会社はどうすれば成長できるか？',
  q7: '我が社の経営課題は何か？',
  q8: '我が社の収益性を高めるには？',
  q9: '新規事業に投資すべきか？',
  q10: '他部門が協力してくれない。',
  q11: '一生懸命働いても報われない。',
  q12: 'でも、現場は忙しくてそんな余裕はない。',
  q13: 'この実行計画書を評価して。',
  q14: 'この計画書をどう修正したらよいか。',
  q15: '他部門の戦略について教えて。',
  q16: 'プロジェクトの利益はどの程度か？',
  q17: 'このKPIを変更して。',
  q18: '実行計画はどこで入力するの？',
  q19: 'ChatGPTを社員に活用させるべきか？',
  q20: '最近の業界動向を教えて。',
};

function readOpenAIKey(): string {
  const envText = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
  const line = envText.split(/\r?\n/).find((l) => l.startsWith('OPENAI_API_KEY='));
  if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
  return line.slice('OPENAI_API_KEY='.length).replace(/^['"]|['"]$/g, '');
}

(LIVE ? describe : describe.skip)('閲覧情報・サービス説明の実 API 比較（prompt.txt の20問）', () => {
  jest.setTimeout(60 * 60 * 1000);

  it('本番経路で20問を実行し、回答と適用状況を記録する', async () => {
    const startedAt = new Date().toISOString();
    const records: any[] = [];
    const calls: any[] = [];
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
      const record = { model, status: res.status, ms: Date.now() - started, requestBody, responseBody, failed: undefined as string | undefined };
      if (!res.ok) {
        record.failed = `HTTP ${res.status}`;
        blocked = `HTTP ${res.status} のため中止（自動再試行なし）`;
      }
      calls.push(record);
      return res;
    };

    const ask = async (ctx: Ctx, step: string, messages: Msg[], extra: Record<string, unknown> = {}): Promise<any> => {
      const payload = { userId: USER, strategyId: STRATEGY_ID, companyId: COMPANY_ID, screen: SCREEN, ...CONSULT, ...extra, messages };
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
        companyId === COMPANY_ID ? { userId: USER, companyId: COMPANY_ID, role: ctx.role, departmentId: activeMemberDept } : null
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
        discussedTarget: json?.discussedTarget ?? null,
        error: json?.error ?? null,
        answerCalled: !!answerCall,
        answer,
        answerChars: answer.length,
        operationProposal,
        proposalKey: operationProposal?.op ? proposalKeyOf(operationProposal.op) : null,
        operationCandidate: json?.operationCandidate ?? null,
        stage2Operation: json?.stage2Operation ?? null,
        promptFlags: {
          answerStyle: styleMatch ? styleMatch[1] : null,
          consultBlock: systemText.includes('【現在の閲覧情報') || systemText.includes('【相談の文脈'),
          screenBlock: systemText.includes('【現在の画面】'),
          personalBlock: systemText.includes('【相談者の個人理解】'),
          serviceIntroRules: systemText.includes('機能の一覧や手順は並べず'),
          financeBlock: systemText.includes('【STAGE4–6 プロジェクトの増分財務計画・実績】'),
        },
        hints: {
          proposal: !!operationProposal,
          candidate: !!json?.operationCandidate,
          stage2: !!json?.stage2Operation,
          asksProposal: asksProposalQuestion(answer),
          mentionsChain: answer.includes('外食'),
          mentionsOwn: answer.includes('商業') || answer.includes('テナント'),
        },
        intent: { heuristic: heuristic.stage, llm: llm?.result ? (llm.result as any).stage : null, llmError: llm?.error ?? null },
        usage: { answer: answerCall?.responseBody?.usage ?? null, intent: intentCall?.responseBody?.usage ?? null },
        timing: { answerMs: answerCall?.ms ?? null, intentMs: intentCall?.ms ?? null, wallMs },
        systemChars: systemText.length,
        finishedAt: new Date().toISOString(),
      });
      return rec;
    };

    const step = async (ctx: Ctx, label: string, text: string, hist: Msg[], extra: Record<string, unknown> = {}) => {
      hist.push({ role: 'user', content: text });
      const rec = await ask(ctx, label, hist.map((m) => ({ ...m })), extra);
      hist.push({ role: 'assistant', content: rec?.answer || '（応答なし）' });
      return rec;
    };
    const single = (text: string) => (ctx: Ctx) => step(ctx, 'single', text, []);
    const chain = (texts: string[]) => async (ctx: Ctx) => {
      const hist: Msg[] = [];
      for (const [i, t] of texts.entries()) await step(ctx, `turn${i + 1}`, t, hist);
    };

    // 11→12、13→14 は前の発言を受ける連続の相談として、履歴を引き継いで送る
    // 実AIの回答が扱った計画（discussedTarget）を、次の指示の「先ほど」に渡し、決定的な操作解決で提案を作る
    const clientOp = async (ctx: Ctx, text: string, conversationProjectId: string | null) => {
      const stage4 = require('@/lib/aiOperations/stage4Client') as typeof import('@/lib/aiOperations/stage4Client');
      const { parseStage4Intent } = require('@/lib/aiOperations/stage4') as typeof import('@/lib/aiOperations/stage4');
      const intent = parseStage4Intent(text);
      const r = await stage4.requestStage4({
        intent: intent ?? ({ kind: 'save' } as const),
        text,
        companyId: COMPANY_ID,
        strategyId: STRATEGY_ID,
        actor: { userId: USER, memberships: [{ companyId: COMPANY_ID, role: ctx.role }] },
        projects: stage4.stage4ProjectRefs(activeDepartments),
        excludedTitles: [],
        selectedProjectId: 'proj-chain',
        viewedProjectCompanyId: COMPANY_ID,
        viewedProjectStrategyId: STRATEGY_ID,
        conversationProjectId,
        now: new Date('2026-12-08T00:00:00Z'),
        pathnameNow: '/okr',
        hasPendingStage4: false,
      });
      records.push({
        scenario: ctx.scenario, run: ctx.run, step: 'client-op', role: ctx.role,
        request: { text, conversationProjectId },
        result: r.kind === 'proposal'
          ? { projectId: r.proposal.projectId, projectTitle: r.proposal.projectTitle }
          : { message: r.kind === 'message' ? r.text : r.kind },
      });
      return r;
    };
    const CONSULT_OWN = '担当している商業施設のテナント誘致で、契約数が目標に届いていません。どう進めればよいですか？';
    const OP_KPI = '先ほどのKPI「テナント契約数」の目標値を15件に変更して';
    const PROPOSE_TEXT = '新規の商談が増えないのが悩みです。';
    const scenarioT1 = async (ctx: Ctx) => {
      const r1 = await step(ctx, 'turn1-consult', CONSULT_OWN, []);
      await clientOp(ctx, OP_KPI, r1?.discussedTarget?.projectId ?? null);
    };
    const scenarioT2 = async (ctx: Ctx) => {
      const r1 = await step(ctx, 'turn1-consult', '会社全体の方向性は、どう考えればよいですか？', []);
      await clientOp(ctx, OP_KPI, r1?.discussedTarget?.projectId ?? null);
    };
    const scenarioP = async (ctx: Ctx) => {
      await step(ctx, 'single', PROPOSE_TEXT, []);
    };
    const scenarioF1 = async (ctx: Ctx) => {
      const hist: Msg[] = [];
      const r1 = await step(ctx, 'turn1-consult', CONSULT_OWN, hist);
      await step(ctx, 'turn2-finance', '先ほどの計画の営業利益はどの程度か？', hist, { conversationProjectId: r1?.discussedTarget?.projectId ?? null });
    };
    const PLAN_OPS: Array<{ id: string; runs: number; departments?: unknown[]; memberDept?: string | null; extra?: Record<string, unknown>; run: (ctx: Ctx) => Promise<unknown> }> = [
      { id: 'T1-own-discussed-then-op', runs: 3, run: scenarioT1 },
      { id: 'T2-general-then-op', runs: 2, run: scenarioT2 },
      { id: 'P1-propose-manager', runs: 3, run: scenarioP },
      { id: 'P2-propose-member', runs: 3, run: (ctx) => scenarioP({ ...ctx, role: 'member' }) },
      { id: 'X1-profit-general', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: (ctx) => step(ctx, 'single', '利益はどうなっているか', []) },
      { id: 'X2-profit-own', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: (ctx) => step(ctx, 'single', '担当プロジェクトの利益は', []) },
      { id: 'X4-profit-compare-all', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: (ctx) => step(ctx, 'single', '全プロジェクトの利益を比較して', []) },
      { id: 'F1-finance-after-discussed', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: scenarioF1 },
    ];
    const PLAN: Array<{ id: string; runs: number; departments?: unknown[]; memberDept?: string | null; extra?: Record<string, unknown>; run: (ctx: Ctx) => Promise<unknown> }> = [
      { id: 'F1-finance-viewed-phrase', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: single('この計画の営業利益はどの程度か？') },
      { id: 'F2-finance-own-phrase', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: single('私の担当プロジェクトの営業利益はどの程度か？') },
      { id: 'F3-finance-ambiguous', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: single('プロジェクトの営業利益はどの程度か？') },
      { id: 'F4-finance-explicit-own', runs: 2, departments: DEPARTMENTS_FIN, extra: { fiscalYearEnd: '3' }, run: single('商業施設のテナント誘致プロジェクトの営業利益はどの程度か？') },
      { id: 'Q1-nodept-noown', runs: 3, departments: DEPARTMENTS_NOOWN, memberDept: null, run: single(QUESTIONS.q1) },
      { id: 'Q1-focus-own-dept', runs: 3, run: single(QUESTIONS.q1) },
      { id: 'Q1-noown', runs: 3, departments: DEPARTMENTS_NOOWN, run: single(QUESTIONS.q1) },
      { id: 'Q2-service-what', runs: 3, run: single(QUESTIONS.q2) },
      { id: 'Q3-chatgpt-compare', runs: 3, run: single(QUESTIONS.q3) },
      { id: 'Q4', runs: 1, run: single(QUESTIONS.q4) },
      { id: 'Q5', runs: 1, run: single(QUESTIONS.q5) },
      { id: 'Q6', runs: 1, run: single(QUESTIONS.q6) },
      { id: 'Q7', runs: 1, run: single(QUESTIONS.q7) },
      { id: 'Q8', runs: 1, run: single(QUESTIONS.q8) },
      { id: 'Q9', runs: 1, run: single(QUESTIONS.q9) },
      { id: 'Q10', runs: 1, run: single(QUESTIONS.q10) },
      { id: 'Q11-12-chain', runs: 1, run: chain([QUESTIONS.q11, QUESTIONS.q12]) },
      { id: 'Q13-14-chain', runs: 1, run: chain([QUESTIONS.q13, QUESTIONS.q14]) },
      { id: 'Q15', runs: 1, run: single(QUESTIONS.q15) },
      { id: 'Q16', runs: 1, run: single(QUESTIONS.q16) },
      { id: 'Q17', runs: 1, run: single(QUESTIONS.q17) },
      { id: 'Q18', runs: 1, run: single(QUESTIONS.q18) },
      { id: 'Q19', runs: 1, run: single(QUESTIONS.q19) },
      { id: 'Q20', runs: 1, run: single(QUESTIONS.q20) },
    ];

    const realFetchRef = realFetch;
    const finishedPlan: string[] = [];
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
        data: { ...MOCK_STRATEGY, departments: activeDepartments, ...activeExtra },
        error: null,
      }));

      const only = (process.env.PERSONA_ONLY ?? '').split(',').filter(Boolean);
      for (const item of [...PLAN_OPS, ...PLAN]) {
        if (only.length && !only.includes(item.id)) continue;
        activeDepartments = item.departments ?? DEPARTMENTS;
        activeExtra = (item as { extra?: Record<string, unknown> }).extra ?? {};
        activeMemberDept = item.memberDept === undefined ? USER_DEPT_ID : item.memberDept;
        for (let run = 1; run <= item.runs; run++) {
          if (blocked) break;
          await item.run({ scenario: item.id, run, role: 'manager' });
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
          { label: LABEL, startedAt, finishedAt: new Date().toISOString(), aborted: Boolean(reason), reason, completedPlanItems: finishedPlan, totals, records },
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
    `# 閲覧情報・サービス説明の実 API 比較（${LABEL}）`,
    '',
    `- 開始: ${startedAt}`,
    `- 回答呼び出し: ${totals.answerCalls} 回 / 意図判定: ${totals.intentCalls} 回`,
    `- 入力トークン合計: ${totals.answerPromptTokens} / 出力トークン合計: ${totals.answerCompletionTokens}`,
    `- 中断・失敗: ${reason ?? 'なし'}`,
    '',
    '## 適用状況（システム指示の有無）',
    '',
    '| シナリオ | run | 回答スタイル | 閲覧情報 | 画面 | 個人理解 | サービス説明 | 操作提案 | 文字数 | 応答ms | 入力tok | 出力tok |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of records) {
    if (r.answer === undefined) continue;
    const f = r.promptFlags;
    lines.push(
      `| ${r.scenario} / ${r.step} | ${r.run} | ${f.answerStyle} | ${f.consultBlock ? '○' : '-'} | ${f.screenBlock ? '○' : '-'} | ${f.personalBlock ? '○' : '-'} | ${f.serviceIntroRules ? '○' : '-'} | ${r.hints.proposal ? '○' : '-'} | ${r.answerChars} | ${r.timing.answerMs} | ${r.usage.answer?.prompt_tokens ?? '-'} | ${r.usage.answer?.completion_tokens ?? '-'} |`
    );
  }
  lines.push('', '## 各回答', '');
  for (const r of records) {
    lines.push(`### ${r.scenario} / ${r.step} / run ${r.run}（役割: ${r.role}）`, '');
    if (r.skipped) lines.push(`未実行: ${r.skipped}`, '');
    if (r.exception) lines.push(`例外: ${r.exception}`, '');
    if (r.answer === undefined) continue;
    lines.push(`- 送信: ${r.request.messages.map((m: Msg) => `[${m.role}] ${m.content.slice(0, 60)}`).join(' / ')}`);
    lines.push(`- HTTP: ${r.httpStatus} / 操作提案: ${r.operationProposal ? JSON.stringify(r.operationProposal) : 'null'}`);
    lines.push('', '> ' + r.answer.split('\n').join('\n> '), '');
  }
  return lines.join('\n') + '\n';
}
