import { PATCH } from './route';

const mockRpc = jest.fn();
const mockAudit = jest.fn();
const mockUpdate = jest.fn();
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({ companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', admin: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: () => {
      const query: Record<string, any> = {};
      query.select = () => query;
      query.eq = () => query;
      query.maybeSingle = async () => ({ data: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', approval_status: 'draft', expires_at: '2027-01-01T00:00:00.000Z', content_version: 4 }, error: null });
      query.update = (...args: unknown[]) => { mockUpdate(...args); return query; };
      return query;
    },
  } }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

const itemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function request(body: object) { return new Request(`http://localhost/api/admin/company-knowledge/${itemId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId: '11111111-1111-4111-8111-111111111111', ...body }) }) as any; }

describe('company knowledge one-step registration approval and edits', () => {
  beforeEach(() => { mockRpc.mockReset().mockResolvedValue({ data: 4, error: null }); mockAudit.mockReset(); mockUpdate.mockReset(); });

  it('registers the saved version transactionally and records the administrator action', async () => {
    const response = await PATCH(request({ action: 'approve', expectedContentVersion: 4 }), { params: Promise.resolve({ id: itemId }) });
    if (!response) throw new Error('PATCH returned no response');
    expect(response.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('approve_company_knowledge_item', {
      p_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p_company_id: '11111111-1111-4111-8111-111111111111',
      p_item_id: itemId, p_expected_content_version: 4,
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'COMPANY_KNOWLEDGE_REGISTERED', targetId: itemId }));
  });

  it('returns conflict after content changed while a reviewer had an older draft open', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'PT409' } });
    const response = await PATCH(request({ action: 'approve', expectedContentVersion: 3 }), { params: Promise.resolve({ id: itemId }) });
    if (!response) throw new Error('PATCH returned no response');
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'content_version_conflict' });
  });
});
