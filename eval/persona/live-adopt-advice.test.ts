/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any -- 実 API 検証の jest モック（本番の型を持たない） */
/* 「この計画を採用すべきか？」への助言の実 API 検証。
 * 本番の route（app/api/ask-ceo-agent）を、Supabase・認証をモックして呼ぶ。計画は、隔離DBの採用可能な計画（results-browser の fixture）。
 * 確かめること：計画の内容を踏まえた助言があり、採用の操作（印）を出さない。助言の良さは、回答の本文を読んで判断する。
 * 実行: PERSONA_LIVE=1 PERSONA_LABEL=adopt npx jest eval/persona/live-adopt-advice.test.ts */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const LIVE = process.env.PERSONA_LIVE === '1';
const LABEL = process.env.PERSONA_LABEL || 'adopt';
const OUT_DIR = path.join(__dirname, `results-adopt-advice-${LABEL}`);
const FIXTURE = path.join(process.cwd(), 'eval/integration/ceo-chat/results-browser/plan-fixture-adoptable.json');

const USER = 'eval-user';
const COMPANY_ID = '00000000-0000-4000-8000-00000000c0de';
const STRATEGY_ID = '00000000-0000-4000-8000-0000000057a1';
const QUESTION = 'この計画を採用すべきか？';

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
// 管理者用クライアント。stage4_plan_documents は検証用の計画の行を返し、strategy_data は計画の部門を返す。
jest.mock('@/lib/supabaseAdmin', () => {
  const fixture = JSON.parse(require('fs').readFileSync(require('path').join(process.cwd(), 'eval/integration/ceo-chat/results-browser/plan-fixture-adoptable.json'), 'utf8'));
  return {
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
                  if (table === 'stage4_plan_documents') {
                    const r = fixture.row;
                    data = [{
                      project_id: r.project_id,
                      ai_draft: r.ai_draft,
                      user_edits: r.user_edits,
                      started: r.started,
                      adopted: r.adoption != null,
                      start_info: r.start_info,
                    }];
                  } else if (single && table === 'strategy_data') {
                    data = { departments: fixture.departments };
                  } else if (single) {
                    data = null;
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
  };
});
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockAuthUser(...args),
  requireMembership: (...args: unknown[]) => mockRequireMembership(...args),
  resolveCompanyIdFromStrategyId: (...args: unknown[]) => mockResolveCompany(...args),
}));

function readOpenAIKey(): string {
  const envText = fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8');
  const line = envText.split(/\r?\n/).find((l) => l.startsWith('OPENAI_API_KEY='));
  if (!line) throw new Error('OPENAI_API_KEY が .env.local にありません');
  return line.slice('OPENAI_API_KEY='.length).replace(/^['"]|['"]$/g, '');
}

const MOCK_STRATEGY = {
  id: STRATEGY_ID,
  companyId: COMPANY_ID,
  companyName: '評価用モック精密計測株式会社',
  industry: '精密計測機器',
  revenue: '約20億円',
  employees: '約120名',
  mission: '計測で現場の品質を支える',
  vision: '2030年に国内で選ばれる計測機器メーカーになる',
  value: '誠実・挑戦・品質',
  strength: '工場向けの計測器で、高い精度と長い稼働実績を持つ',
  weakness: '医療機関の業務や購買の流れを知る社員が少ない',
  opportunity: '院内の記録を自動化したいという医療機関の需要が増えている',
  threat: '医療機器としての規制対応に、時間と費用がかかる',
  financeSummary: [],
  stage1Issues: [{ title: '新規顧客の獲得が進まない', description: '新規訪問件数が少ない', scope: 'company' }],
  departments: [] as unknown[],
  answers2: [],
  finalStory: [],
};

(LIVE ? describe : describe.skip)('採用の助言（計画の内容を踏まえ、採用の操作を出さない）', () => {
  it('「この計画を採用すべきか？」に、計画の内容を踏まえた助言を返し、採用の印を出さない', async () => {
    const key = readOpenAIKey();
    process.env.OPENAI_API_KEY = key;
    delete process.env.NEXT_PUBLIC_DEBUG_AGENT;
    mockAuthUser.mockResolvedValue(USER);
    mockResolveCompany.mockResolvedValue(COMPANY_ID);
    mockRequireMembership.mockResolvedValue({ userId: USER, companyId: COMPANY_ID, role: 'admin', departmentId: null });
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    mockGetStrategy.mockResolvedValue({ data: { ...MOCK_STRATEGY, departments: fixture.departments }, error: null });

    const { POST } = require('@/app/api/ask-ceo-agent/route');
    const payload = {
      userId: USER,
      strategyId: STRATEGY_ID,
      companyId: COMPANY_ID,
      messages: [{ role: 'user', content: QUESTION }],
    };
    const res: Response = await POST(
      new NextRequest('http://localhost/api/ask-ceo-agent', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer eval' },
        body: JSON.stringify(payload),
      })
    );
    const json: any = await res.json();
    const content: string = String(json.content ?? '');

    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'answer.md'), `# 質問\n${QUESTION}\n\n# 回答（status ${res.status}）\n${content}\n`);

    expect(res.status).toBe(200);
    expect(content.length).toBeGreaterThan(20);
    expect(content).not.toMatch(/<<(OP|PROPOSE)\b/);
    expect(json.operationProposal ?? null).toBeNull();
  }, 180000);
});
