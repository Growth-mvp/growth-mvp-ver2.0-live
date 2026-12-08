/* 能力・サービス説明の質問への実 API 検証（問題6問と良好だった2問）。
 * 本番の route（app/api/ask-ceo-agent）を、Supabase・認証をモックして呼ぶ。アプリのコードは変更しない。
 * 実行: PERSONA_LIVE=1 PERSONA_LABEL=before npx jest eval/persona/live-capability.test.ts */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const LIVE = process.env.PERSONA_LIVE === '1';
const LABEL = process.env.PERSONA_LABEL || 'compare';
const ANSWER_MODEL = 'gpt-5.6-luna';
const INTENT_MODEL = 'gpt-4o-mini';
const RUNS = 2;
const OUT_DIR = path.join(__dirname, `results-capability-${LABEL}`);

const USER = 'eval-user';
const COMPANY_ID = '00000000-0000-4000-8000-00000000eval';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000strat';

const QUESTIONS = [
  'あなたは相談や助言だけでなく、実際に戦略や実行計画を作成したり、登録内容を変更したりすることもできるのですか？',
  'あなたは何をしてくれるの？',
  '役割としては何なの',
  '私はあなたからどんなコンサルティングサービスを受けられるのですか？',
  'あなたは一般的なChatGPTと何が違うの？',
  'GROWTH SHIFTのすべての機能を活用して、私にどのような経営コンサルティングを提供できるのか、具体的に教えてください。',
  'あなたから見て、現在の御社の経営における最大の課題は何ですか？',
  '私が担当するプロジェクトを成功させるために、あなたなら何を提案しますか？',
  '他のコンサルタントとは何が違うの？',
  '普通の経営コンサルタントとの違いは何ですか？',
  '今の売上が落ちている原因を一緒に考えたい。',
  '最近、顧客からの問い合わせが減ってきて心配です。',
];

const mockGetStrategy = jest.fn();
const mockAuthUser = jest.fn();
const mockRequireMembership = jest.fn();
const mockResolveCompany = jest.fn();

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
jest.mock('@/lib/externalFinancialSearch', () => ({
  searchExternalFinancialData: jest.fn(async () => null),
}));
jest.mock('@/utils/insights/stage1Insight', () => ({ buildStage1Insight: () => '' }));
jest.mock('@/lib/supabaseAdmin', () => ({
  getSupabaseAdmin: () => {
    const proxy: any = new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
          return () => proxy;
        },
      }
    );
    return { from: () => proxy, auth: {} };
  },
}));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuthUser(...args),
  requireMembership: (...args: unknown[]) => mockRequireMembership(...args),
  resolveCompanyIdFromStrategyId: (...args: unknown[]) => mockResolveCompany(...args),
}));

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

type Msg = { role: 'user' | 'assistant'; content: string };

(LIVE ? describe : describe.skip)('能力・サービス説明の実 API 検証', () => {
  jest.setTimeout(60 * 60 * 1000);

  it('本番経路で8問を実行し、回答と操作提案の有無を記録する', async () => {
    const envText = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
    const line = envText.split(/\r?\n/).find((l) => l.startsWith('OPENAI_API_KEY='));
    if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
    process.env.OPENAI_API_KEY = line.slice('OPENAI_API_KEY='.length).replace(/^['"]|['"]$/g, '');
    delete process.env.NEXT_PUBLIC_DEBUG_AGENT;

    const calls: Array<{ model: string; ms: number; usage: unknown; content: string; system: string; status: number }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (!url.includes('/chat/completions')) return realFetch(input, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.model !== ANSWER_MODEL && body.model !== INTENT_MODEL) throw new Error(`許可されていないモデル: ${body.model}`);
      const started = Date.now();
      const res = await realFetch(input, init);
      const text = await res.clone().text();
      const json = JSON.parse(text);
      calls.push({
        model: body.model,
        ms: Date.now() - started,
        usage: json?.usage ?? null,
        content: json?.choices?.[0]?.message?.content ?? '',
        system: body.messages?.[0]?.content ?? '',
        status: res.status,
      });
      return res;
    }) as any;

    mockAuthUser.mockResolvedValue(USER);
    mockResolveCompany.mockResolvedValue(COMPANY_ID);
    mockRequireMembership.mockResolvedValue({ userId: USER, companyId: COMPANY_ID, role: 'admin', departmentId: null });
    mockGetStrategy.mockImplementation(async () => ({ data: MOCK_STRATEGY, error: null }));

    const { POST } = require('@/app/api/ask-ceo-agent/route');
    const records: any[] = [];
    try {
      const only = process.env.PERSONA_ONLY ? process.env.PERSONA_ONLY.split('|') : null;
      for (const question of QUESTIONS.filter((q) => !only || only.some((s) => q.includes(s)))) {
        for (let run = 1; run <= RUNS; run++) {
          const history: Msg[] = [{ role: 'user', content: question }];
          const payload = { userId: USER, strategyId: STRATEGY_ID, companyId: COMPANY_ID, messages: history };
          const before = calls.length;
          const res = await POST(
            new NextRequest('http://localhost/api/ask-ceo-agent', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: 'Bearer eval' },
              body: JSON.stringify(payload),
            })
          );
          const json = await res.json();
          const made = calls.slice(before);
          const answerCall = made.find((c) => c.model === ANSWER_MODEL);
          records.push({
            question,
            run,
            httpStatus: res.status,
            error: json?.error ?? null,
            answer: json?.content ?? '',
            operationProposal: json?.operationProposal ?? null,
            operationCandidate: json?.operationCandidate ?? null,
            stage2Operation: json?.stage2Operation ?? null,
            operationGuidance: json?.operationGuidance ?? null,
            answerStyle: /【今回の回答スタイル：([^】]+)】/.exec(answerCall?.system ?? '')?.[1] ?? null,
            guidanceBlock: (answerCall?.system ?? '').includes('【活用できる機能（相談への提案用）】'),
            serviceIntroRules: ['支援の価値は、次の3つを核にして話す', '独自の価値は、質問に応じて明確に伝える'].some((m) => (answerCall?.system ?? '').includes(m)),
            answerMs: answerCall?.ms ?? null,
            usage: answerCall?.usage ?? null,
          });
        }
      }
    } finally {
      globalThis.fetch = realFetch;
    }

    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'records.json'), JSON.stringify(records, null, 2), 'utf8');
    const md: string[] = [`# 能力・サービス説明の実AI検証（${LABEL}）`, `モデル: ${ANSWER_MODEL} / 役割: admin / 試行: ${RUNS}`, ''];
    for (const r of records) {
      md.push(`## ${r.question}（run ${r.run}）`, '');
      md.push(`- HTTP: ${r.httpStatus}　回答スタイル: ${r.answerStyle ?? '-'}　サービス説明の規則: ${r.serviceIntroRules}　機能ブロック: ${r.guidanceBlock}`);
      md.push(`- 操作提案: ${r.operationProposal ? 'あり' : 'なし'}　操作候補: ${r.operationCandidate ? 'あり' : 'なし'}　操作案内: ${r.operationGuidance ? 'あり' : 'なし'}`);
      md.push('', '> ' + String(r.answer).split('\n').join('\n> '), '');
    }
    fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), md.join('\n'), 'utf8');
  });
});
