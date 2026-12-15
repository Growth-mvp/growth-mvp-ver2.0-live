/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

jest.mock('server-only', () => ({}));

const mockCreate = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: class {
    chat = { completions: { create: (...args: unknown[]) => mockCreate(...args) } };
  },
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn(() => ({})) }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(async () => 'user-1'),
  requireMembership: jest.fn(async () => ({ userId: 'user-1', companyId: 'company-a', role: 'member', departmentId: null })),
}));
jest.mock('@/lib/inputGuardLogger', () => ({ logInputGuard: jest.fn(), checkSuspiciousKeywords: jest.fn(() => []) }));
jest.mock('@/utils/supabase/strategy', () => ({
  getFullStrategyDataByStrategyId: jest.fn(async () => ({
    data: { mission: '顧客の成功を支える', departments: [{ name: '品質管理' }] },
    error: null,
  })),
}));

import { POST } from './route';

const QUALITY_SITUATION =
  '出荷前の製品を確認したところ、検査記録には「基準内」と記載されていた。一方、現物には基準を外れているように見える箇所があった。';
const PRIORITY_SITUATION = '会議で新しい施策の優先順位が急に変わった。事前の相談がなかった。';

function req(situationText: string) {
  return new NextRequest('http://localhost/api/org-alignment/generate', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({
      strategyId: 'strategy-1',
      situationText,
      myRecognitionText: '自分では判断できない',
      idealText: '出荷前に確認してほしい',
      expectationText: '判断の前提を確認したい',
      counterpartyType: 'manager',
    }),
  });
}

function aiReply(content: Record<string, unknown>) {
  return { choices: [{ message: { content: JSON.stringify(content) } }] };
}

const BASE_AI = {
  title: 't',
  inputSummary: '要約',
  issueType: 'culture_motivation',
  participantRecognitionHypothesis: '確認前の仮説：相手側は別の基準で判断した可能性がある。',
  companyRecognition: 'c',
  alignmentPoints: ['問い1'],
  alignmentDraft: {
    facts: '記録と現物の不一致を確認した',
    criteria: '相談者の基準：出荷前に確認したい。相手側の基準：確認前の仮説。',
    evidence: '検査記録と現物の該当箇所を、基準書の項目と照らして確認する',
    agreement: '当面の保留と事実確認を先に決める。そのうえで再発防止を検討する',
  },
  recommendedNextAction: { title: 'a', detail: 'b' },
  riskLevel: 'medium',
  riskReason: 'r',
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'sk-test-dummy';
});

describe('組織変革ルームの生成API：緊急性と事実・仮説の区別', () => {
  it('品質懸念の例は、AIが routine と返しても「すぐに確認・連絡」を返す', async () => {
    mockCreate.mockResolvedValueOnce(
      aiReply({ ...BASE_AI, urgency: { level: 'routine', category: 'none', basis: '' } }),
    );
    const res = await POST(req(QUALITY_SITUATION));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.result.urgency.level).toBe('immediate');
    expect(json.result.urgency.category).toBe('quality');
    expect(json.result.urgency.guidance).toContain('社内規程で定められた品質の窓口');
    expect(json.result.issueType).toBe('品質・安全に関わる懸念');
  });

  it('品質懸念の例の分類は、権限・意思決定のズレではなく品質・安全の懸念として送る', async () => {
    mockCreate.mockResolvedValueOnce(aiReply(BASE_AI));
    await POST(req(QUALITY_SITUATION));
    const prompt = JSON.stringify(mockCreate.mock.calls[0][0].messages);
    expect(prompt).toContain('品質・安全に関わる懸念として整理してください');
    expect(prompt).not.toContain('権限・意思決定のズレ」として整理してください');
  });

  it('優先順位のずれの例は、緊急性の手がかりがなければ通常のすり合わせのまま', async () => {
    mockCreate.mockResolvedValueOnce(
      aiReply({ ...BASE_AI, urgency: { level: 'routine', category: 'none', basis: '優先順位の変更に関する意見の違い' } }),
    );
    const res = await POST(req(PRIORITY_SITUATION));
    const json = await res.json();
    expect(json.result.urgency.level).toBe('routine');
    expect(json.result.urgency.guidance).toContain('判断基準・役割・優先順位のずれ');
  });

  it('AIへの指示に、事実と仮説の区別・確認前の仮説・緊急性の目安・安全確保の順序を含める', async () => {
    mockCreate.mockResolvedValueOnce(aiReply(BASE_AI));
    await POST(req(QUALITY_SITUATION));
    const prompt = JSON.stringify(mockCreate.mock.calls[0][0].messages);
    expect(prompt).toContain('事実と仮説を分ける');
    expect(prompt).toContain('確認前の仮説');
    expect(prompt).toContain('immediate');
    expect(prompt).toContain('すぐに確認・連絡');
    expect(prompt).toContain('当面の安全確保・事実確認を先に');
    expect(prompt).toContain('urgency');
    expect(mockCreate.mock.calls[0][0].model).toBe('gpt-5.6-luna');
  });

  it('AIの出力が空でも、フォールバックの4項目と緊急性の目安を返し、仮説は確認前と明示する', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: '' } }] });
    const res = await POST(req(QUALITY_SITUATION));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.result.urgency.level).toBe('immediate');
    expect(json.result.alignmentDraft.criteria).toContain('確認前の仮説');
    expect(json.result.participantRecognitionHypothesis).toContain('確認前の仮説');
    expect(Object.keys(json.result.alignmentDraft).sort()).toEqual(['agreement', 'criteria', 'evidence', 'facts']);
  });

  it('返却された結果に、不正や法令違反を認定する表現を含まない', async () => {
    mockCreate.mockResolvedValueOnce(aiReply(BASE_AI));
    const res = await POST(req(QUALITY_SITUATION));
    const text = JSON.stringify((await res.json()).result);
    expect(text).not.toMatch(/不正が確定|法令違反が確定|違反と認定|不正と認定/);
  });
});
