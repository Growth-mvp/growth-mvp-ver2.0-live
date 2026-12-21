jest.mock('server-only', () => ({}));
const mockGetUser = jest.fn();
const mockMembership = jest.fn();
const mockCompletion = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: (...args: unknown[]) => mockGetUser(...args),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertMinRole: async (value: { role: string } | null) => { if (!value || value.role !== 'manager') throw new Error('forbidden'); },
}));
jest.mock('@/lib/openai', () => ({ openai: { chat: { completions: { create: (...args: unknown[]) => mockCompletion(...args) } } } }));
jest.mock('@/lib/modelConfig', () => ({ getOpenAIModelParamsForProcess: () => ({ model: 'test-model' }) }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({}) }));

import { POST } from './route';

const companyId = '11111111-1111-4111-8111-111111111111';
const payload = { companyId, strategyDataId: 's1', ceoIntent: '地域の顧客を支える', mvv: {}, targets: [], finance: [], issueBlocks: [], swot: { strength: '保守力', weakness: '', opportunity: '', threat: '' }, otAnalysis: { opportunity: ['未採用候補'] } };
const request = (body: unknown) => new Request('http://localhost/api/stage2/analyze-issues', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer token' }, body: JSON.stringify(body) }) as any;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId, role: 'manager' });
  mockCompletion.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ issues: [{ title: '既存顧客向け保守事業の成長機会', content: '保守力を生かす', importance: '目標に関係する', impact: '収益改善の可能性', evidence: '顧客情報とO/T候補', crossSwot: 'SO', unknowns: '需要規模は未確認', priority: 1 }] }) } }] });
});

it('認証のない依頼を拒否する', async () => {
  mockGetUser.mockResolvedValue(null);
  const response = await POST(request(payload));
  expect(response.status).toBe(401);
  expect(mockCompletion).not.toHaveBeenCalled();
});

it('権限確認後に構造化された企業固有の課題案を返す', async () => {
  const response = await POST(request(payload));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ issues: [{ title: '既存顧客向け保守事業の成長機会', crossSwot: 'SO', priority: 1 }] });
  expect(mockCompletion).toHaveBeenCalledTimes(1);
});
