jest.mock('server-only', () => ({}));

const mockGetUserId = jest.fn();
const mockMembership = jest.fn();
const mockFrom = jest.fn();
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: () => mockGetUserId(),
  requireMembership: (...args: unknown[]) => mockMembership(...args),
  assertMinRole: async (membership: { role: string }) => {
    if (!['manager', 'admin'].includes(membership.role)) throw new Error('forbidden');
  },
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ from: mockFrom }) }));

import { POST } from './route';

const companyId = '00000000-0000-4000-8000-00000000000a';
const strategyId = '00000000-0000-4000-8000-0000000000a1';
const projectId = 'project-a';
const changes = [{ itemKey: 'EFFECT:REVENUE_UP', ym: '2027-01', amountYen: 25_000_000, grossMarginPct: 50, expectedBeforeKey: 'null' }];
const departments = [{ projects: [{ id: projectId, financeEffect: { kind: 'REVENUE_UP' } }] }];
const mockWrite = jest.fn();
let visible = true;
let revisionConflict = false;

const request = (overrides: Record<string, unknown> = {}) => new Request('http://localhost/api/stage5/finance-actuals', {
  method: 'POST',
  headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
  body: JSON.stringify({ companyId, strategyId, projectId, changes, ...overrides }),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUserId.mockResolvedValue('verified-actor');
  mockMembership.mockResolvedValue({ companyId, role: 'manager' });
  visible = true;
  revisionConflict = false;
  mockFrom.mockImplementation(() => {
    let patch: Record<string, unknown> | undefined;
    const where: Record<string, unknown> = {};
    const query = {
      select: () => query,
      update: (input: Record<string, unknown>) => { patch = input; return query; },
      eq: (key: string, value: unknown) => { where[key] = value; return query; },
      async maybeSingle() {
        if (!visible || where.id !== strategyId || where.company_id !== companyId) return { data: null, error: null };
        if (patch) {
          mockWrite(patch, where);
          return { data: revisionConflict ? null : { id: strategyId, revision: 8, departments: patch.departments }, error: null };
        }
        return { data: { id: strategyId, revision: 7, departments }, error: null };
      },
    };
    return query;
  });
});

describe('STAGE5 財務実績更新API', () => {
  it('認証済みの管理職は会社・戦略・版を指定して、実績だけを保存できる', async () => {
    const response = await POST(request({ actorId: 'untrusted-actor' }));
    expect(response.status).toBe(200);
    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({ updated_by: 'verified-actor' }), {
      id: strategyId, company_id: companyId, revision: 7,
    });
    const saved = await response.json();
    const p = saved.departments[0].projects[0];
    expect(p.financeActuals[0]).toMatchObject({ amountYen: 25_000_000, grossMarginPct: 50, recordedBy: 'verified-actor' });
    expect(p.financeEffect).toEqual({ kind: 'REVENUE_UP' });
  });

  it('一般社員と他社の戦略は更新できない', async () => {
    mockMembership.mockResolvedValueOnce({ companyId, role: 'member' });
    expect((await POST(request())).status).toBe(403);
    expect(mockFrom).not.toHaveBeenCalled();
    visible = false;
    expect((await POST(request())).status).toBe(403);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('不正金額、同項目の重複、変更前の値が異なる依頼は保存されない', async () => {
    expect((await POST(request({ changes: [{ ...changes[0], amountYen: -1 }] }))).status).toBe(400);
    expect((await POST(request({ changes: [changes[0], changes[0]] }))).status).toBe(400);
    expect((await POST(request({ changes: [{ ...changes[0], expectedBeforeKey: 'old' }] }))).status).toBe(409);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('版が競合したときは再取得して同じ月の変更前を確認し、書き込めなければ409を返す', async () => {
    revisionConflict = true;
    expect((await POST(request())).status).toBe(409);
    expect(mockWrite).toHaveBeenCalledTimes(3);
  });
});
