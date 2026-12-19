import { POST } from './route';

const mockRpc = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({ companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', admin: { rpc: (...args: unknown[]) => mockRpc(...args) } }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

const payload = {
  companyId: '11111111-1111-4111-8111-111111111111', topicKey: 'policy.remote', kind: 'official_policy',
  title: '架空の勤務方針', summary: '在宅勤務は週2日まで。', versionNo: 1,
  effectiveFrom: '2026-01-01', effectiveUntil: null, expiresAt: '2027-01-01T00:00:00.000Z',
  sourceLabel: '架空資料 p.2', audienceRoles: ['admin'], targetJobTitles: ['企画職'], targetGrades: [],
  knowledgeChunks: [{ heading: '在宅勤務の頻度', content: '在宅勤務は週2日まで。', sourceRef: 'p.2' }], knowledgeChunksReviewed: true,
};
function request(body: object = payload) { return new Request('http://localhost/api/admin/company-knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as any; }

describe('company knowledge atomic draft persistence', () => {
  beforeEach(() => { mockRpc.mockReset().mockResolvedValue({ data: [{ item_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', content_version: 1 }], error: null }); mockAudit.mockReset(); });

  it('writes the reviewed parent and chunks in one company-scoped transaction RPC', async () => {
    const response = await POST(request());
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(201);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('save_company_knowledge_draft_with_chunks', expect.objectContaining({
      p_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_company_id: payload.companyId,
      p_item: expect.objectContaining({ audience_roles: ['admin'], target_job_titles: ['企画職'] }),
      p_chunks: payload.knowledgeChunks, p_mark_chunks_reviewed: true,
    }));
    expect(mockAudit).toHaveBeenCalledTimes(1);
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
