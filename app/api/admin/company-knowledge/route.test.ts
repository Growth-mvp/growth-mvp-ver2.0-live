import { POST } from './route';

const mockInsertItem = jest.fn();
const mockInsertChunks = jest.fn();
const mockDelete = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({ companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', admin: {
    from: (table: string) => {
      const query: Record<string, any> = { select: jest.fn(() => query), single: async () => ({ data: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', approval_status: 'draft' }, error: null }),
        delete: jest.fn(() => { mockDelete(); return query; }), eq: jest.fn(() => query), maybeSingle: async () => ({ data: null, error: null }) };
      query.insert = (values: unknown) => table === 'company_knowledge_items'
        ? (mockInsertItem(values), query)
        : (mockInsertChunks(values), Promise.resolve({ error: mockInsertChunks.mock.results.at(-1)?.value ?? null }));
      return query;
    },
  } }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

const payload = {
  companyId: '11111111-1111-4111-8111-111111111111', topicKey: 'policy.remote', kind: 'official_policy',
  title: '架空の勤務方針', summary: '在宅勤務は週2日まで。', versionNo: 1,
  effectiveFrom: '2026-01-01', effectiveUntil: null, expiresAt: '2027-01-01T00:00:00.000Z',
  sourceLabel: '架空資料 p.2', audienceRoles: ['member'], targetJobTitles: [], targetGrades: [],
  knowledgeChunks: [{ heading: '在宅勤務の頻度', content: '在宅勤務は週2日まで。', sourceRef: 'p.2' }],
};
function request() { return new Request('http://localhost/api/admin/company-knowledge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) as any; }

describe('company knowledge confirmed draft persistence', () => {
  beforeEach(() => { mockInsertItem.mockReset(); mockInsertChunks.mockReset().mockReturnValue(null); mockDelete.mockReset(); mockAudit.mockReset(); });

  it('stores only the reviewed draft and its structured chunks after the explicit confirmation request', async () => {
    const response = await POST(request());
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(201);
    expect(mockInsertItem).toHaveBeenCalledWith(expect.objectContaining({ approval_status: 'draft', summary: payload.summary }));
    expect(mockInsertChunks).toHaveBeenCalledWith([{ company_id: payload.companyId, item_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', chunk_no: 0, heading: '在宅勤務の頻度', content: '在宅勤務は週2日まで。', source_ref: 'p.2' }]);
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  it('deletes the draft when writing its chunks fails', async () => {
    mockInsertChunks.mockReturnValue({ message: 'synthetic failure' });
    const response = await POST(request());
    if (!response) throw new Error('POST returned no response');
    expect(response.status).toBe(503);
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
