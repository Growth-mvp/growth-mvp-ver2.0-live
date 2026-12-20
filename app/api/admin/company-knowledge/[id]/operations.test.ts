import { NextRequest } from 'next/server';
import { DELETE, PATCH } from './route';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const mockAudit = jest.fn();
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

const mockState: { results: Array<{ data: unknown; error: unknown }>; calls: Array<{ table: string; op: string; args: unknown[] }> } = { results: [], calls: [] };
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({
    companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    admin: {
      from(table: string) {
        const chain: Record<string, (...args: unknown[]) => unknown> = {};
        for (const op of ['select', 'eq', 'update', 'delete']) {
          chain[op] = (...args: unknown[]) => { mockState.calls.push({ table, op, args }); return chain; };
        }
        chain.maybeSingle = async () => mockState.results.shift() ?? { data: null, error: null };
        return chain;
      },
    },
  }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));

async function patch(body: Record<string, unknown>): Promise<Response> {
  return (await PATCH(new Request(`http://localhost/api/admin/company-knowledge/${ITEM}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ companyId: COMPANY, ...body }) }) as never, { params: Promise.resolve({ id: ITEM }) })) as Response;
}
async function remove(): Promise<Response> {
  return (await DELETE(new NextRequest(`http://localhost/api/admin/company-knowledge/${ITEM}?companyId=${COMPANY}`, { method: 'DELETE' }), { params: Promise.resolve({ id: ITEM }) })) as Response;
}

beforeEach(() => {
  mockState.results = [];
  mockState.calls = [];
  mockAudit.mockReset();
});

describe('company knowledge: withdraw (参照停止)', () => {
  it('withdraws an approved item for this company only and records the action', async () => {
    mockState.results = [
      { data: { id: ITEM, approval_status: 'approved', expires_at: '2099-01-01T00:00:00.000Z', content_version: 1 }, error: null },
      { data: { id: ITEM }, error: null },
    ];
    const res = await patch({ action: 'revoke' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, approvalStatus: 'revoked' });
    const update = mockState.calls.find((call) => call.op === 'update');
    expect(update?.args[0]).toMatchObject({ approval_status: 'revoked', revoked_by: ACTOR });
    expect(mockState.calls.filter((call) => call.op === 'eq').map((call) => call.args)).toEqual(expect.arrayContaining([['company_id', COMPANY]]));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'COMPANY_KNOWLEDGE_REVOKED', companyId: COMPANY }));
  });

  it('refuses to withdraw an item that is not currently approved', async () => {
    mockState.results = [{ data: { id: ITEM, approval_status: 'draft', expires_at: '2099-01-01T00:00:00.000Z', content_version: 1 }, error: null }];
    const res = await patch({ action: 'revoke' });
    expect(res.status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('does not report success when a concurrent change means no row was withdrawn', async () => {
    mockState.results = [
      { data: { id: ITEM, approval_status: 'approved', expires_at: '2099-01-01T00:00:00.000Z', content_version: 1 }, error: null },
      { data: null, error: null },
    ];
    const res = await patch({ action: 'revoke' });
    expect(res.status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('company knowledge: delete (削除)', () => {
  it('deletes only the item of this company and records the deletion', async () => {
    mockState.results = [{ data: { id: ITEM }, error: null }];
    const res = await remove();
    expect(res.status).toBe(200);
    expect(mockState.calls.find((call) => call.op === 'delete')).toBeDefined();
    expect(mockState.calls.filter((call) => call.op === 'eq').map((call) => call.args)).toEqual(expect.arrayContaining([['company_id', COMPANY], ['id', ITEM]]));
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'COMPANY_KNOWLEDGE_DELETED' }));
  });

  it('answers 409 and records nothing when the item is not found for this company', async () => {
    mockState.results = [{ data: null, error: null }];
    const res = await remove();
    expect(res.status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('rejects a malformed item id before touching the database', async () => {
    const res = (await DELETE(new NextRequest('http://localhost/x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'not-a-uuid' }) })) as Response;
    expect(res.status).toBe(400);
    expect(mockState.calls).toHaveLength(0);
  });
});

describe('company knowledge: replacement (差し替え) and approved-version immutability', () => {
  it('does not edit an approved version in place; a replacement must be saved as a new version', async () => {
    mockState.results = [{ data: { id: ITEM, approval_status: 'approved', expires_at: '2099-01-01T00:00:00.000Z', content_version: 3 }, error: null }];
    const res = await patch({ action: 'edit_draft', expectedContentVersion: 3, versionNo: 4 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'approved_version_is_immutable' });
    expect(mockState.calls.some((call) => call.op === 'update')).toBe(false);
  });
});
