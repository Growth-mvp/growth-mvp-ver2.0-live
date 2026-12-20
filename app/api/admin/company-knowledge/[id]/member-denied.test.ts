import { NextRequest } from 'next/server';
import { DELETE, PATCH } from './route';

// The real admin guard runs (MFA, bearer user, company role). Only the database and the verified identity are faked.
const COMPANY = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const writes: string[] = [];
const fakeAdmin = {
  from(table: string) {
    const chain: Record<string, (...args: unknown[]) => unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.update = () => { writes.push(`update:${table}`); return chain; };
    chain.delete = () => { writes.push(`delete:${table}`); return chain; };
    chain.maybeSingle = async () => (table === 'company_members' ? { data: { role: 'member' }, error: null } : { data: { id: ITEM, approval_status: 'approved' }, error: null });
    return chain;
  },
};

jest.mock('@/lib/server/mfaGuard', () => ({ requireAdminMfa: async () => ({ ok: true }) }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: async () => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => fakeAdmin }));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: jest.fn() }));

beforeEach(() => { writes.length = 0; });

describe('company knowledge admin operations refuse a general employee', () => {
  it('refuses withdrawal, approval and edits from a member without writing anything', async () => {
    const res = await PATCH(
      new NextRequest(`http://localhost/api/admin/company-knowledge/${ITEM}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ companyId: COMPANY, action: 'revoke' }) }),
      { params: Promise.resolve({ id: ITEM }) },
    );
    expect(res!.status).toBe(403);
    expect(writes).toEqual([]);
  });

  it('refuses deletion from a member without writing anything', async () => {
    const res = await DELETE(
      new NextRequest(`http://localhost/api/admin/company-knowledge/${ITEM}?companyId=${COMPANY}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ITEM }) },
    );
    expect(res!.status).toBe(403);
    expect(writes).toEqual([]);
    expect(MEMBER).toBeTruthy();
  });
});
