import { POST } from './route';
import { buildSurveyAggregateChunk } from '@/lib/companyKnowledge/surveyAnalytics';

const mockRpc = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({ companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', admin: { rpc: (...args: unknown[]) => mockRpc(...args) } }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

const payload = {
  companyId: '11111111-1111-4111-8111-111111111111', topicKey: 'policy.remote', kind: 'action_guidelines',
  title: '架空の勤務方針', summary: '在宅勤務は週2日まで。', versionNo: 1,
  effectiveFrom: '2026-01-01', effectiveUntil: null, expiresAt: '2027-01-01T00:00:00.000Z',
  sourceLabel: '架空資料 p.2', audienceRoles: ['admin'], targetJobTitles: ['企画職'], targetGrades: [],
  knowledgeChunks: [{ heading: '在宅勤務の頻度', content: '在宅勤務は週2日まで。', sourceRef: 'p.2' }], knowledgeChunksReviewed: false,
};
function request(body: object = payload) { return new Request('http://localhost/api/admin/company-knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as any; }

describe('company knowledge atomic draft persistence', () => {
  beforeEach(() => { mockRpc.mockReset().mockImplementation((name: string) => Promise.resolve(name === 'save_company_knowledge_draft_with_coverage' ? { data: [{ item_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', content_version: 1 }], error: null } : { data: true, error: null })); mockAudit.mockReset(); });

  it('writes approved summary plus automatically screened safe details without claiming manual review', async () => {
    const response = await POST(request({ ...payload, knowledgeChunks: [...payload.knowledgeChunks, { heading: '個人情報', content: 'tanaka@example.test さんの部署は営業部です。', sourceRef: 'p.3' }] }));
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(201);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('save_company_knowledge_draft_with_coverage', expect.objectContaining({
      p_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_company_id: payload.companyId,
      p_item: expect.objectContaining({ audience_roles: ['admin'], target_job_titles: ['企画職'] }),
      p_chunks: [{ ...payload.knowledgeChunks[0], autoSafetyStatus: 'safe' }], p_mark_chunks_reviewed: false,
    }));
    expect(mockAudit).toHaveBeenCalledTimes(2);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'COMPANY_KNOWLEDGE_DETAILS_AUTO_SCREENED', metadata: { safeCount: 1, heldCount: 1, administratorReviewed: false } }));
    expect(await response.json()).toMatchObject({ heldChunkCount: 1 });
  });

  it('screens summary text too, so copying a held detail into the summary cannot persist it', async () => {
    const response = await POST(request({
      ...payload,
      summary: '重点施策を継続する。\n山田太郎さんの個別査定結果はA評価です。',
      knowledgeChunks: [
        { heading: '重点施策', content: '売上目標を前年比10%成長とする。', sourceRef: 'p.2' },
        { heading: '個別情報', content: '山田太郎さんの個別査定結果はA評価です。', sourceRef: 'p.3' },
      ],
    }));
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(201);
    expect(mockRpc.mock.calls[0][1].p_item.summary).toBe('重点施策を継続する。');
    expect(mockRpc.mock.calls[0][1].p_chunks).toEqual([{ heading: '重点施策', content: '売上目標を前年比10%成長とする。', sourceRef: 'p.2', autoSafetyStatus: 'safe' }]);
    expect(JSON.stringify(mockRpc.mock.calls[0][1])).not.toContain('山田太郎');
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'COMPANY_KNOWLEDGE_DETAILS_AUTO_SCREENED', metadata: { safeCount: 1, heldCount: 2, administratorReviewed: false } }));
  });

  it('persists confirmed theme counts, valid-answer denominator and reporting period into the searchable chunk RPC', async () => {
    const aggregate = buildSurveyAggregateChunk({ surveyName: '株式会社ジャーナル 社員アンケート', periodFrom: '2026-01-01', periodUntil: '2026-01-31',
      surveyQuestions: ['宅配事業への挑戦は評価されるか'], targetPopulation: '全社員', populationCount: 60, responseCount: 36, usageScope: '経営改善',
      metrics: { dataRowCount: 36, freeTextQuestions: [{ question: '宅配事業への挑戦は評価されるか', validAnswers: 36, withheld: false, themes: [{ theme: '人事評価制度への不満', count: 36, percentage: 100 }], unclassifiedCount: 0 }], numericQuestions: [] } });
    const surveyPayload = { ...payload, kind: 'survey_summary', topicKey: 'journal.survey.2026', title: '株式会社ジャーナル社員アンケート',
      summary: '架空の社員アンケート集計', targetJobTitles: [], surveyName: '株式会社ジャーナル 社員アンケート', surveyPeriodFrom: '2026-01-01', surveyPeriodUntil: '2026-01-31',
      surveyQuestions: ['宅配事業への挑戦は評価されるか'], targetPopulation: '全社員', populationCount: 60, responseCount: 36, usageScope: '経営改善', aggregateConfirmed: true,
      surveyMetrics: { metrics: { dataRowCount: 36, freeTextQuestions: [{ question: '宅配事業への挑戦は評価されるか', validAnswers: 36, withheld: false, themes: [{ theme: '人事評価制度への不満', count: 36, percentage: 100 }], unclassifiedCount: 0 }], numericQuestions: [] }, generalizedTopics: '新規事業の評価を確認する', excludedChunkKeys: [] },
      knowledgeChunks: aggregate, knowledgeChunksReviewed: true };
    const response = await POST(request(surveyPayload));
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(201);
    const sentChunks = mockRpc.mock.calls[0][1].p_chunks as Array<{ content: string }>;
    expect(sentChunks).toHaveLength(2);
    expect(sentChunks[1]).toMatchObject({ autoSafetyStatus: 'safe' });
    expect(mockRpc.mock.calls[0][1].p_item.survey_metrics).toEqual(surveyPayload.surveyMetrics);
    expect(sentChunks[1].content).toContain('36/36件');
    expect(sentChunks[1].content).toContain('分母=36件');
    expect(sentChunks[1].content).toContain('2026-01-01〜2026-01-31');
    expect(sentChunks[1].content).toContain('人事評価制度への不満');
    expect(sentChunks[1].content).not.toContain('回答原文');
  });

  it('maps atomic version conflicts to HTTP 409 without attempting compensating deletes', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'PT409' } });
    const response = await POST(request({ ...payload, itemId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', expectedContentVersion: 1 }));
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'content_version_conflict' });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
