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
const payload = { companyId, strategyDataId: 's1', ceoIntent: '地域の顧客を支える', mvv: {}, targets: [{ label: '営業利益率', base: 6, dueYear: 2030 }], finance: [{ year: 2025, revenue: 420 }], issueBlocks: [], swot: { strength: '保守力', weakness: '', opportunity: '', threat: '' }, otAnalysis: { opportunity: ['未採用候補'], sources: [{ index: 2, title: '業界動向' }], evidence: { findings: [{ sourceIndex: 2, statement: '保守需要が増加' }] } } };
const request = (body: unknown) => new Request('http://localhost/api/stage2/analyze-issues', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer token' }, body: JSON.stringify(body) }) as any;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue('user-1');
  mockMembership.mockResolvedValue({ companyId, role: 'manager' });
  mockCompletion.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ issues: [{ title: '既存顧客向け保守事業の成長機会', content: '保守力を生かす', importance: '目標に関係する', impact: '収益改善の可能性', evidence: '顧客情報とO/T候補', crossSwot: 'SO', unknowns: '需要規模は未確認', priority: 1, priorId: null }] }) } }] });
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
  const prompt = mockCompletion.mock.calls[0][0].messages[1].content;
  expect(prompt).toContain('営業利益率');
  expect(prompt).toContain('保守需要が増加');
  expect(prompt).toContain('業界動向');
});

it('前回案をモデルに渡さず、生成後に同名の課題IDを再利用する', async () => {
  mockCompletion.mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify({ issues: [{ title: '以前の課題名', content: '内容', importance: '理由', impact: '影響', evidence: '根拠', crossSwot: 'SO', unknowns: '', priority: 1, priorId: 'stable-issue-1' }] }) } }] });
  const response = await POST(request({ ...payload, priorIssues: [{ id: 'stable-issue-1', title: '以前の課題名' }] }));
  expect(response.status).toBe(200);
  expect((await response.json()).issues[0].id).toBe('stable-issue-1');
  expect(mockCompletion.mock.calls[0][0].messages[1].content).not.toContain('以前の課題名');
});


it('増収だけで増益を賄う仮定を円換算し、単位未確認時には省略する', async () => {
  const data = { ...payload, finance: [{ year: 2025, revenue: 160000000, operatingIncome: 1500000 }],
    targets: [{ label: '売上高', base: 175, unit: '百万円', dueYear: 2030 }, { label: '営業利益', base: 8, unit: '百万円', dueYear: 2030 }] };
  await POST(request({ ...data, confirmedYenYears: [2025] }));
  await POST(request(data));
  expect(JSON.parse(mockCompletion.mock.calls[0][0].messages[1].content).gapScenario)
    .toMatchObject({ revenueDeltaYen: 15000000, profitDeltaYen: 6500000, incrementalOperatingMarginPct: 43.3 });
  expect(JSON.parse(mockCompletion.mock.calls[1][0].messages[1].content).gapScenario).toBeUndefined();
});

it('出力上限に達して本文が返らなかった場合は、時間予算内で一度だけ再試行する', async () => {
  mockCompletion.mockResolvedValueOnce({ choices: [{ finish_reason: 'length', message: { content: null } }] });
  const response = await POST(request(payload));
  expect(response.status).toBe(200);
  expect(mockCompletion).toHaveBeenCalledTimes(2);
  expect(mockCompletion.mock.calls[1][0]).toMatchObject({ reasoning_effort: 'low' });
  expect(mockCompletion.mock.calls[1][1]).toMatchObject({ maxRetries: 0 });
});

it('拒否された応答は再試行せず、診断コードのみを返す', async () => {
  mockCompletion.mockResolvedValueOnce({ choices: [{ message: { content: null, refusal: 'private refusal text' } }] });
  const response = await POST(request(payload));
  expect(response.status).toBe(502);
  expect(mockCompletion).toHaveBeenCalledTimes(1);
  const body = await response.json();
  expect(body.stage).toBe('refused');
  expect(JSON.stringify(body)).not.toContain('private refusal text');
});
