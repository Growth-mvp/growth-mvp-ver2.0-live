/* eslint-disable @typescript-eslint/no-explicit-any -- DB・認証モックの型は意図的に緩く定義している */
jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: jest.fn() }));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: jest.fn(async () => undefined),
  extractAuditMetadata: jest.fn(() => ({ ip: null, userAgent: null })),
}));

import { POST } from './route';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';

const USER = '99999999-9999-4999-8999-999999999999';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const INVITE_ID = '44444444-4444-4444-8444-444444444444';
const INVITEE = 'invitee@example.com';
const TOKEN = 'a'.repeat(64);
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2000-01-01T00:00:00.000Z';

type Invite = {
  id: string;
  company_id: string;
  email: string;
  role: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by: string | null;
};

function invite(overrides: Partial<Invite> = {}): Invite {
  return {
    id: INVITE_ID,
    company_id: COMPANY,
    email: INVITEE,
    role: 'member',
    expires_at: FUTURE,
    accepted_at: null,
    accepted_by: null,
    ...overrides,
  };
}

function setupAdmin(opts: {
  invite: Invite;
  email?: string;
  existing?: { company_id: string; user_id: string; role: string } | null;
  upsertError?: unknown;
}) {
  const state = {
    upserts: [] as Array<{ rows: any[]; options: any }>,
    invitePatches: [] as any[],
    rpcCalls: [] as any[],
  };
  const user = {
    id: USER,
    email: opts.email ?? INVITEE,
    email_confirmed_at: '2026-01-01T00:00:00.000Z',
    identities: [],
    user_metadata: {},
    created_at: '2026-01-01T00:00:00.000Z',
  };

  const admin: any = {
    rpc: async (fn: string, args: any) => {
      state.rpcCalls.push({ fn, ...args });
      if (opts.upsertError) return { data: null, error: { message: 'database unavailable' } };
      const role = opts.existing?.role && ['member', 'manager', 'admin'].indexOf(opts.existing.role) > ['member', 'manager', 'admin'].indexOf(opts.invite.role)
        ? opts.existing.role
        : opts.invite.role;
      state.invitePatches.push({ accepted_by: args.p_user_id });
      return { data: [{ company_id: opts.invite.company_id, role }], error: null };
    },
    from: (table: string) => {
      if (table === 'company_invites') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: opts.invite, error: null }) }),
          }),
          update: (payload: any) => ({
            eq: () => ({
              is: () => ({
                select: () => ({
                  maybeSingle: async () => {
                    state.invitePatches.push(payload);
                    return { data: { id: opts.invite.id }, error: null };
                  },
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'company_members') {
        return {
          select: () => {
            const filters: Record<string, unknown> = {};
            const builder: any = {
              eq: (col: string, val: unknown) => {
                filters[col] = val;
                return builder;
              },
              maybeSingle: async () => {
                const hit =
                  opts.existing &&
                  opts.existing.company_id === filters.company_id &&
                  opts.existing.user_id === filters.user_id
                    ? opts.existing
                    : null;
                return { data: hit, error: null };
              },
            };
            return builder;
          },
          upsert: async (rows: any[], options: any) => {
            state.upserts.push({ rows, options });
            return { error: opts.upsertError ?? null };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        getUserById: jest.fn(async () => ({ data: { user }, error: null })),
      },
    },
  };

  (getSupabaseAdmin as jest.Mock).mockReturnValue(admin);
  return { state };
}

function req(body: unknown) {
  return new Request('http://localhost/api/invites/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify(body),
  }) as any;
}

describe('POST /api/invites/accept（department_id を消さない）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(USER);
  });

  it('新規所属は一括RPCで受諾し、department_id を上書きしない', async () => {
    const { state } = setupAdmin({ invite: invite({ role: 'manager' }) });

    const res = await POST(req({ token: TOKEN }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true, companyId: COMPANY, role: 'manager' });
    expect(state.rpcCalls).toEqual([{ fn: 'accept_company_invite', p_invite_id: INVITE_ID, p_user_id: USER, p_email: INVITEE }]);
  });

  it('既存所属者の再受諾では部門を消さず、role も下げない', async () => {
    const { state } = setupAdmin({
      invite: invite({ role: 'member' }),
      existing: { company_id: COMPANY, user_id: USER, role: 'admin' },
    });

    const res = await POST(req({ token: TOKEN }));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.role).toBe('admin');
    expect(state.rpcCalls).toHaveLength(1);
  });

  it('招待と別のメールのユーザーは 403 で、所属を作らない（従来の本人確認を維持）', async () => {
    const { state } = setupAdmin({ invite: invite(), email: 'someone-else@example.com' });
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await POST(req({ token: TOKEN }));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(JSON.stringify(json)).not.toContain(INVITEE);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(INVITEE);
    expect(state.rpcCalls).toHaveLength(0);
    errorLog.mockRestore();
  });

  it('期限切れの招待は所属を作らない', async () => {
    const { state } = setupAdmin({ invite: invite({ expires_at: PAST }) });

    const res = await POST(req({ token: TOKEN }));

    expect(res.status).toBe(410);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('受諾RPCが失敗したとき成功を返さず、原子的に失敗扱いにする', async () => {
    const { state } = setupAdmin({ invite: invite(), upsertError: { message: 'failure' } });
    const res = await POST(req({ token: TOKEN }));

    expect(res.status).toBe(500);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.invitePatches).toHaveLength(0);
  });
});
