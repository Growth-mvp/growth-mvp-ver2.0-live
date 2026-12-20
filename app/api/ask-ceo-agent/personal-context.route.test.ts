jest.mock('@/lib/companyKnowledge/queryIntent', () => ({ shouldExpandCompanyKnowledgeQuery: () => false, expandCompanyKnowledgeQuery: async () => null }));
/* ask-ceo-agent の実経路で、個人理解ブロックの反映・範囲・所属解除後の停止を確認する。
 * 通常は応答を固定し、DBは架空データ。ASK_ROUTE_LIVE=1 のときだけ実AIを呼び、回答を eval/personal-ai-compare に保存する。 */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const live = process.env.ASK_ROUTE_LIVE === '1';
const mockChatCreate = jest.fn();
const recordedCalls: unknown[] = [];

jest.mock('openai', () => {
  const real = live ? jest.requireActual('openai').default : null;
  return {
    __esModule: true,
    default: class {
      chat = {
        completions: {
          create: async (args: any) => {
            recordedCalls.push(args);
            if (real) {
              const client = new real({ apiKey: process.env.OPENAI_API_KEY });
              return client.chat.completions.create(args);
            }
            return mockChatCreate(args);
          },
        },
      };
      constructor(_opts: unknown) {}
    },
  };
});
jest.mock('@/utils/supabase/strategy', () => ({ getFullStrategyDataByStrategyId: jest.fn() }));
jest.mock('@/utils/supabase/normalize', () => ({ normalizeStrategyData: (x: unknown) => x }));
jest.mock('@/lib/inputGuardLogger', () => ({ checkSuspiciousKeywords: () => ({}), logInputGuard: jest.fn() }));
jest.mock('@/lib/supabase/agentLogs', () => ({ insertAgentLog: jest.fn(async () => undefined) }));
jest.mock('@/lib/intentRouter', () => {
  const actual = jest.requireActual('@/lib/intentRouter');
  return { ...actual, classifyLLM: jest.fn(async () => ({ stage: 'strategy', confidence: 0.9, reasons: [] })) };
});
jest.mock('@/lib/facilitatorProtocol', () => ({ buildFacilitatorBlock: () => '' }));
jest.mock('@/lib/facilitatorSchema', () => ({ buildJSONOutputInstruction: () => '', safeParseFacilitatorJSON: () => null }));
jest.mock('@/utils/insights/stage1Insight', () => ({ buildStage1Insight: () => ({}) }));
jest.mock('@/lib/helpPrompt', () => ({ buildHelpSystemPrompt: () => '' }));
jest.mock('@/lib/growthKnowledge', () => ({ pickRelevantKnowledge: () => [] }));
jest.mock('@/lib/externalFinancialSearch', () => ({ searchExternalFinancialData: jest.fn() }));
jest.mock('@/lib/rag/indexer', () => ({ getGrowthRagIndex: () => ({ docs: [], chunks: [], loadedAt: 0 }) }));
jest.mock('@/lib/rag/retriever', () => ({ retrieveGrowthKnowledge: () => ({ hits: [] }) }));
jest.mock('@/lib/rag/prompt', () => ({ buildRagContextBlock: () => '', buildRagDebugFooter: () => '' }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(),
  requireMembership: jest.fn(),
  resolveCompanyIdFromStrategyId: jest.fn(),
}));

import { getFullStrategyDataByStrategyId } from '@/utils/supabase/strategy';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, resolveCompanyIdFromStrategyId } from '@/lib/server/rbacGuard';
import { POST } from './route';

const ME = 'user-field';
const OTHER = 'user-owner';
const STRATEGY = 'strategy-a';
const COMPANY = 'company-a';
const HEADER = '【相談者の個人理解】';

const STRATEGY_ROW = {
  id: STRATEGY,
  companyName: '架空製造株式会社',
  departments: [
    {
      id: 'dept-sales',
      name: '営業部',
      mission: '顧客の課題に寄り添う',
      strategy: '新規の顧客開拓を強め、既存顧客の継続を守る',
      projects: [
        {
          title: '新規顧客の開拓',
          reason: '受注を増やす',
          ownerUserId: OTHER,
          okrsV2: [{ label: '新規受注件数', target: 120, unit: '件', due: '2026-11', actual: { value: 78, asOf: '2026-11', recordedAt: '2026-12-01T00:00:00.000Z' } }],
        },
        {
          title: '既存顧客の継続',
          reason: '継続率を保つ',
          ownerUserId: ME,
          okrsV2: [{ label: '継続率', target: 0.9, unit: '%', due: '2026-11', actual: { value: 0.86, asOf: '2026-11', recordedAt: '2026-12-01T00:00:00.000Z' } }],
        },
      ],
    },
  ],
};

const PROFILE_ROWS = [
  { user_id: ME, company_id: COMPANY, position_category: 'field_staff', job_title: '営業担当', responsibilities: '既存顧客の定期訪問', consulting_style: 'auto' },
];

/* 架空のDB：個人プロフィールの表だけ中身を持つ。ほかの表は空として扱う */
function tableChain(rows: Record<string, unknown>[]) {
  let filtered = rows;
  const api: any = {
    select: () => api,
    eq: (column: string, value: unknown) => {
      filtered = filtered.filter((r) => r[column] === value);
      return api;
    },
    maybeSingle: async () => ({ data: filtered[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve({ data: filtered, error: null }).then(resolve, reject),
  };
  for (const m of ['insert', 'upsert', 'update', 'delete', 'order', 'limit', 'in', 'gte', 'lte', 'is', 'neq']) {
    api[m] = () => api;
  }
  return api;
}

function fakeAdmin(profileRows: Record<string, unknown>[]) {
  return {
    from: (table: string) => (table === 'user_company_profiles' ? tableChain(profileRows) : tableChain([])),
    rpc: async () => ({ data: null, error: null }),
  };
}

function req(userId = ME) {
  return new NextRequest('http://localhost/api/ask-ceo-agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
    body: JSON.stringify({
      userId,
      strategyId: STRATEGY,
      companyId: COMPANY,
      messages: [{ role: 'user', content: '私は今、何を優先すべきですか？' }],
    }),
  });
}

function systemPromptOf(call: any): string {
  return String(call.messages[0].content);
}

function personalSection(prompt: string): string {
  const start = prompt.indexOf(HEADER);
  if (start < 0) return '';
  const rest = prompt.slice(start + HEADER.length);
  const next = rest.search(/\n【/);
  return next < 0 ? rest : rest.slice(0, next);
}

beforeAll(() => {
  process.env.OPENAI_API_KEY = live ? process.env.OPENAI_API_KEY || loadKey() : 'test-key';
});

function loadKey(): string | undefined {
  const file = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(file)) return undefined;
  const m = /^OPENAI_API_KEY=(.+)$/m.exec(fs.readFileSync(file, 'utf8'));
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined;
}

beforeEach(() => {
  jest.clearAllMocks();
  recordedCalls.length = 0;
  mockChatCreate.mockResolvedValue({ choices: [{ message: { content: 'OK' } }] });
  (getFullStrategyDataByStrategyId as jest.Mock).mockResolvedValue({ data: STRATEGY_ROW, error: null });
  (getSupabaseAdmin as jest.Mock).mockReturnValue(fakeAdmin(PROFILE_ROWS));
  (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(ME);
  (resolveCompanyIdFromStrategyId as jest.Mock).mockResolvedValue(COMPANY);
  (requireMembership as jest.Mock).mockResolvedValue({ userId: ME, companyId: COMPANY, role: 'member', departmentId: 'dept-sales' });
});

describe('個人理解ブロックの経路（架空データ）', () => {
  it('一般利用者には、本人の担当プロジェクトだけが個人理解に入り、他の人の担当は入らない', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    const section = personalSection(systemPromptOf(recordedCalls[0]));
    expect(section).toContain('既存顧客の継続');
    expect(section).toContain('［担当］');
    expect(section).not.toContain('新規顧客の開拓');
    expect(section).toContain('現場社員・専門職');
  });

  it('管理職は所属部門のプロジェクトを、担当かどうかを示して受け取る', async () => {
    (requireMembership as jest.Mock).mockResolvedValue({ userId: ME, companyId: COMPANY, role: 'manager', departmentId: 'dept-sales' });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const section = personalSection(systemPromptOf(recordedCalls[0]));
    expect(section).toContain('新規顧客の開拓（営業部）［所属部門の施策・担当は別］');
    expect(section).toContain('既存顧客の継続（営業部）［担当］');
  });

  it('プロフィールが無い利用者は、個人理解なしで従来どおり相談に答える', async () => {
    (getSupabaseAdmin as jest.Mock).mockReturnValue(fakeAdmin([]));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(systemPromptOf(recordedCalls[0])).not.toContain(HEADER);
  });

  it('所属を解除された利用者は、企業の相談そのものを受けられず、AIにもプロフィールは渡らない', async () => {
    (requireMembership as jest.Mock).mockResolvedValue(null);
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(recordedCalls).toHaveLength(0);
  });

  it('他人の名義では、個人理解を読まずに拒否される', async () => {
    const res = await POST(req(OTHER));
    expect(res.status).toBe(403);
    expect(recordedCalls).toHaveLength(0);
  });
});

const liveIt = live ? it : it.skip;

liveIt('実AI：同じ相談に対する一般利用者（現場社員）の回答を保存する', async () => {
  const res = await POST(req());
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(typeof body.content).toBe('string');
  const outDir = path.join(process.cwd(), 'eval', 'personal-ai-compare');
  fs.writeFileSync(
    path.join(outDir, 'route-live.md'),
    `# ask-ceo-agent 経路での実AI回答（架空データ・一般利用者）\n\n## 送った個人理解\n\n${personalSection(systemPromptOf(recordedCalls[0]))}\n\n## 回答\n\n${body.content}\n`,
    'utf8',
  );
}, 120000);
