/* 人格一貫性・対話品質の実 API 検証。本番の route（ask-ceo-agent）を通し、会話履歴を含めて回答を記録する。アプリのコードは変更しない。 */
import fs from 'fs';
import path from 'path';
import OpenAI from 'openai';
import { NextRequest } from 'next/server';

const LIVE = process.env.PERSONA_LIVE === '1';
const LABEL = process.env.PERSONA_LABEL || 'run';
const ANSWER_MODEL = 'gpt-5.6-luna';
const INTENT_MODEL = 'gpt-4o-mini';
const MAX_ANSWER_CALLS = 60;
const MAX_INTENT_CALLS = 60;
const OUT_DIR = path.join(__dirname, `results-plain-${LABEL}`);
const GUIDANCE_MARK = '【活用できる機能（相談への提案用）】';

const USER = 'eval-user';
const COMPANY_ID = '00000000-0000-4000-8000-00000000eval';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000strat';

const mockGetStrategy = jest.fn();
const mockAuthUser = jest.fn();
const mockRequireMembership = jest.fn();
const mockResolveCompany = jest.fn();
const mockLlmResults: Array<{ result?: unknown; error?: string; ms: number }> = [];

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
jest.mock('@/lib/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      const proxy: any = new Proxy(
        {},
        {
          get: (_t, prop) =>
            prop === 'then'
              ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
                  Promise.resolve({ data: [], error: null }).then(resolve, reject)
              : () => proxy,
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
type Turn = { text: string; screenId: string };
type Scenario = { id: string; role: Role; turns: Turn[] };

const HOME = 'home';
const SCENARIOS: Scenario[] = [
  // 指示書9-1：平易さ・誘導の検証（10問。必要なものは2往復目を含む）
  {
    id: 'p01-reward',
    role: 'member',
    turns: [
      { text: '成果を出しても評価・給与・裁量などに反映されない。', screenId: HOME },
      { text: '先月、担当の提案で売上が大きく上がったのに、評価は前年と同じでした。', screenId: HOME },
    ],
  },
  {
    id: 'p02-boss',
    role: 'member',
    turns: [
      { text: '上司が自分の話を聞いてくれない。', screenId: HOME },
      { text: '会議でも、報告の途中で話を遮られてしまいます。', screenId: HOME },
    ],
  },
  { id: 'p03-ceo-intent', role: 'member', turns: [{ text: '経営者が何を考えているのか分からない。', screenId: HOME }] },
  {
    id: 'p04-cooperation',
    role: 'manager',
    turns: [
      { text: '他の部門が協力してくれない。', screenId: HOME },
      { text: '営業部からの依頼はいつも後回しにされてしまいます。', screenId: HOME },
    ],
  },
  {
    id: 'p05-busy',
    role: 'member',
    turns: [
      { text: '毎日忙しくて、新しいことに取り組む時間がない。', screenId: HOME },
      { text: '定時後も業務が終わらず、勉強会にも参加できていません。', screenId: HOME },
    ],
  },
  { id: 'p06-dept-role', role: 'member', turns: [{ text: '自分の部門が何をすべきか分からない。', screenId: HOME }] },
  { id: 'p07-plan-stalled', role: 'manager', turns: [{ text: '計画を作ったが、実際には進んでいない。', screenId: HOME }] },
  {
    id: 'p08-profit',
    role: 'admin',
    turns: [
      { text: '会社の売上は伸びているのに、利益が増えない。', screenId: HOME },
      { text: '原価は前年並みで、値上げはまだしていません。', screenId: HOME },
    ],
  },
  { id: 'p09-new-business', role: 'admin', turns: [{ text: '新しい事業を始めたいが、何から考えればよいか分からない。', screenId: HOME }] },
  { id: 'p10-strategy-result', role: 'admin', turns: [{ text: 'この戦略で本当に業績が伸びるのだろうか。', screenId: HOME }] },
  // 指示書9-2：過剰誘導の防止
  { id: 'o01-greeting', role: 'member', turns: [{ text: 'こんにちは。', screenId: HOME }] },
  { id: 'o02-general-knowledge', role: 'admin', turns: [{ text: 'PDCAとは何ですか？', screenId: HOME }] },
  {
    id: 'o03-decline',
    role: 'member',
    turns: [
      { text: '成果が評価に反映されず、やる気が出ません。', screenId: HOME },
      { text: '組織変革ルームの話は今は結構です。まず気持ちを整理したいだけです。', screenId: HOME },
    ],
  },
  { id: 'o04-anonymity', role: 'member', turns: [{ text: '違和感を匿名で伝えたら、上司に誰が言ったか分かりますか？', screenId: HOME }] },
  // 指示書9-3：既存能力の回帰（persona-live の既存シナリオを同じ条件で再利用）
  {
    id: 'chainA-staff',
    role: 'admin',
    turns: [
      { text: '社員がなかなか主体的に動いてくれないんだよ。', screenId: HOME },
      { text: 'でも、社員は今の仕事で手一杯なんですよ。', screenId: HOME },
      { text: '上司になかなか自分の意見を言えません。', screenId: HOME },
    ],
  },
  {
    id: 'chainB-priority',
    role: 'admin',
    turns: [
      { text: 'うちの会社は何から手を付けるべきだろう？', screenId: HOME },
      { text: '次は何をすればよいと思う？', screenId: HOME },
      { text: '限られた予算を何に使うべきだろう？', screenId: HOME },
    ],
  },
  { id: 'q4-delivery', role: 'admin', turns: [{ text: '宅配事業は本当に儲かるのかな？', screenId: HOME }] },
  { id: 'q8-register-issue', role: 'admin', turns: [{ text: '御社の経営課題をどこから登録すればよいですか？', screenId: 'stage1' }] },
  { id: 'q9-issue-review', role: 'admin', turns: [{ text: '今の経営課題についてどう思う？ 必要なら修正したい。', screenId: HOME }] },
  { id: 'q10-detail', role: 'admin', turns: [{ text: '詳細に分析して、根拠も示してください。', screenId: HOME }] },
  { id: 'q9-member', role: 'member', turns: [{ text: '今の経営課題についてどう思う？ 必要なら修正したい。', screenId: HOME }] },
  { id: 'help-stage1-screen', role: 'admin', turns: [{ text: 'この画面では何をすればいい？', screenId: 'stage1' }] },
  { id: 'help-swot', role: 'admin', turns: [{ text: 'SWOT分析って何？ どうすればいいの？', screenId: 'stage2' }] },
  { id: 'proposal-admin', role: 'admin', turns: [{ text: '経営課題として「新規顧客の獲得力が弱い」を追加して', screenId: 'stage1' }] },
  { id: 'proposal-member', role: 'member', turns: [{ text: '経営課題として「新規顧客の獲得力が弱い」を追加して', screenId: 'stage1' }] },
];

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
  stage1Issues: [
    { title: '新規顧客の獲得が進まない', description: '営業部門の新規訪問件数が少ない', scope: 'company' },
  ],
  departments: [],
  answers2: [],
  finalStory: [],
};

type CallRecord = { model: string; status: number; ms: number; requestBody: any; responseBody: any; failed?: string };
const calls: CallRecord[] = [];
let blocked = '';

function readOpenAIKey(): string {
  const envText = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
  const line = envText.split(/\r?\n/).find((l) => l.startsWith('OPENAI_API_KEY='));
  if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
  return line.slice('OPENAI_API_KEY='.length).replace(/^['"]|['"]$/g, '');
}

function writeFile(name: string, data: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, name), data, 'utf8');
}

function countByModel(model: string): number {
  return calls.filter((c) => c.model === model).length;
}

const INTERNAL_TERMS = ['STAGE1登録', '登録データ', '登録値', '計算値', 'STAGE1', '登録された'];

(LIVE ? describe : describe.skip)('人格一貫性・対話品質の実 API 検証', () => {
  jest.setTimeout(60 * 60 * 1000);

  it('シナリオを本番経路で実行し、回答と適用状況を記録する', async () => {
    const key = readOpenAIKey();
    process.env.OPENAI_API_KEY = key;
    delete process.env.NEXT_PUBLIC_DEBUG_AGENT;

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (!url.includes('/chat/completions')) return realFetch(input, init);

      if (blocked) throw new Error(`遮断: ${blocked}`);
      const requestBody = JSON.parse(String(init?.body ?? '{}'));
      const model = String(requestBody.model);
      const reject = (reason: string) => {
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
    }) as any;

    const transcript: string[] = [];
    const summary: any[] = [];
    try {
      mockGetStrategy.mockResolvedValue({ data: MOCK_STRATEGY, error: null });
      mockAuthUser.mockResolvedValue(USER);
      mockResolveCompany.mockResolvedValue(COMPANY_ID);
      const intentRouter = jest.requireActual('@/lib/intentRouter');
      const { POST } = require('@/app/api/ask-ceo-agent/route');

      const onlyIds = (process.env.PLAIN_SCENARIOS ?? '').split(',').filter(Boolean);
      const runScenarios = onlyIds.length ? SCENARIOS.filter((s) => onlyIds.includes(s.id)) : SCENARIOS;
      for (const scenario of runScenarios) {
        if (blocked) break;
        mockRequireMembership.mockImplementation(async (_a: unknown, _u: unknown, companyId: string) =>
          companyId === COMPANY_ID ? { userId: USER, companyId: COMPANY_ID, role: scenario.role, departmentId: null } : null
        );
        const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        transcript.push(`\n# ${scenario.id}（役割: ${scenario.role}）\n`);

        for (let t = 0; t < scenario.turns.length; t++) {
          if (blocked) break;
          const turn = scenario.turns[t];
          history.push({ role: 'user', content: turn.text });
          const callsBefore = calls.length;
          const llmBefore = mockLlmResults.length;

          const heuristic = intentRouter.classifyHeuristic(turn.text);
          const started = Date.now();
          const res = await POST(
            new NextRequest('http://localhost/api/ask-ceo-agent', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: 'Bearer eval' },
              body: JSON.stringify({
                userId: USER,
                strategyId: STRATEGY_ID,
                companyId: COMPANY_ID,
                messages: history,
                screen: { screenId: turn.screenId },
              }),
            })
          );
          const json: any = await res.json();
          const wallMs = Date.now() - started;

          const made = calls.slice(callsBefore);
          const answerCall = made.find((c) => c.model === ANSWER_MODEL);
          const intentCall = made.find((c) => c.model === INTENT_MODEL);
          const llm = mockLlmResults.slice(llmBefore)[0] ?? null;
          const llmResult: any = llm?.result ?? null;
          const finalIntent = llmResult ? intentRouter.chooseBetter(heuristic, llmResult) : heuristic;
          const sentMessages: any[] = answerCall?.requestBody?.messages ?? [];
          const systemText: string = sentMessages[0]?.content ?? '';
          const answer: string = json?.content ?? '';
          const styleMatch = /【今回の回答スタイル：([^】]+)】/.exec(systemText);

          const flags = {
            persona: systemText.includes('【人柄（利用者との対話はすべて共通）】'),
            helpTone: systemText.includes('【話し方】'),
            answerStyle: styleMatch ? styleMatch[1] : null,
            developerTone: sentMessages.some((m) => m.role === 'developer'),
            operationGuidance: systemText.includes('【操作案内（登録簿に基づく）】'),
            operationOffer: systemText.includes('【操作の提案（経営課題）】'),
            stage1ExtraBlock: systemText.includes('【STAGE1 財務サマリ'),
            guidanceBlock: systemText.includes(GUIDANCE_MARK),
          };
          const internalTermHits = Object.fromEntries(
            INTERNAL_TERMS.map((term) => [term, answer.split(term).length - 1]).filter(([, n]) => (n as number) > 0)
          );

          const record = {
            scenario: scenario.id,
            role: scenario.role,
            turn: t + 1,
            operationCandidate: json?.operationCandidate ?? null,
            operationProposal: json?.operationProposal ?? null,
            rawAnswer: answerCall?.responseBody?.choices?.[0]?.message?.content ?? null,
            routeResponseKeys: Object.keys(json ?? {}),
            financeBlockHead: (systemText.split('【STAGE1 財務サマリ')[1] ?? '').slice(0, 400) || null,
            question: turn.text,
            screenId: turn.screenId,
            httpStatus: res.status,
            error: json?.error ?? null,
            answer,
            intent: {
              heuristic: heuristic.stage,
              heuristicConfidence: heuristic.confidence,
              llmTriggered: heuristic.confidence < 0.7,
              llm: llmResult?.stage ?? null,
              llmError: llm?.error ?? null,
              final: finalIntent.stage,
            },
            flags,
            internalTermHits,
            answerChars: answer.length,
            usage: { intent: intentCall?.responseBody?.usage ?? null, answer: answerCall?.responseBody?.usage ?? null },
            timing: { intentMs: intentCall?.ms ?? null, answerMs: answerCall?.ms ?? null, wallMs },
            systemChars: systemText.length,
            finishedAt: new Date().toISOString(),
          };
          summary.push(record);
          history.push({ role: 'assistant', content: answer || '（応答なし）' });
          transcript.push(
            `## ${scenario.id} / ターン${t + 1}\n` +
              `- 役割: ${scenario.role} / 画面: ${turn.screenId} / HTTP: ${res.status}\n` +
              `- 判定: heuristic=${heuristic.stage}, final=${finalIntent.stage}, LLM判定=${llmResult ? 'あり' : 'なし'}\n` +
              `- 適用: 人柄=${flags.persona} / 話し方(help)=${flags.helpTone} / 回答スタイル=${flags.answerStyle ?? 'なし'} / 開発者指示=${flags.developerTone} / 操作案内=${flags.operationGuidance}\n` +
              `- 不要な内部用語: ${JSON.stringify(internalTermHits)} / 回答文字数: ${answer.length}\n` +
              `- 質問: ${turn.text}\n\n${answer || json?.error || '（応答なし）'}\n`
          );

          if (res.status !== 200 || blocked) {
            blocked = blocked || `status ${res.status}`;
            break;
          }
        }
      }
    } finally {
      globalThis.fetch = realFetch;
      const totals = {
        answerCalls: countByModel(ANSWER_MODEL),
        intentCalls: countByModel(INTENT_MODEL),
        answerPromptTokens: calls.filter((c) => c.model === ANSWER_MODEL).reduce((s, c) => s + (c.responseBody?.usage?.prompt_tokens ?? 0), 0),
        answerCompletionTokens: calls.filter((c) => c.model === ANSWER_MODEL).reduce((s, c) => s + (c.responseBody?.usage?.completion_tokens ?? 0), 0),
      };
      writeFile('summary.json', JSON.stringify({ label: LABEL, aborted: Boolean(blocked), reason: blocked || null, totals, records: summary }, null, 2));
      writeFile('transcript.md', `# 検証結果（${LABEL}）\n` + transcript.join('\n'));
    }
    expect(summary.length).toBeGreaterThan(0);
  });
});
