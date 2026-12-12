/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase chain mock deliberately mirrors a fluent client */
jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: jest.fn() }));
jest.mock('@/lib/server/mfaGuard', () => ({ requireAdminMfa: jest.fn() }));

import { POST } from './route';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';

const INVITEE = 'invitee@example.com';
const CALLER = '10000000-0000-4000-8000-000000000001';

function request() {
  return new Request('http://localhost/api/admin/members/invite', {
    method: 'POST',
    headers: { authorization: 'Bearer test-auth', 'content-type': 'application/json' },
    body: JSON.stringify({ email: INVITEE, role: 'manager' }),
  });
}

describe('POST /api/admin/members/invite', () => {
  const originalEnv = {
    appUrl: process.env.NEXT_PUBLIC_APP_URL,
    resend: process.env.RESEND_API_KEY,
  };
  let logs: string[];
  let spies: jest.SpyInstance[];

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.RESEND_API_KEY;
    (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(CALLER);
    (requireAdminMfa as jest.Mock).mockResolvedValue({ ok: true });
    logs = [];
    spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((value) => typeof value === 'string' ? value : JSON.stringify(value)).join(' '));
      })
    );

    const chain: any = {
      select: () => chain,
      eq: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: { company_id: 'company-test', role: 'admin' }, error: null }),
      update: () => chain,
      is: () => chain,
      insert: async () => ({ error: null }),
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve({ error: null }).then(resolve, reject),
    };
    (getSupabaseAdmin as jest.Mock).mockReturnValue({ from: jest.fn(() => chain) });
  });

  afterEach(() => {
    spies.forEach((spy) => spy.mockRestore());
    if (originalEnv.appUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalEnv.appUrl;
    if (originalEnv.resend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalEnv.resend;
  });

  it('fragment形式の招待リンクを返し、メール・tokenをログへ出さない', async () => {
    const response = await POST(request());
    const body = await response.json();
    const link = new URL(body.inviteLink);
    const token = new URLSearchParams(link.hash.slice(1)).get('token');

    expect(response.status).toBe(200);
    expect(link.pathname).toBe('/invite/accept');
    expect(link.search).toBe('');
    expect(token).toMatch(/^[0-9a-f]{64}$/i);
    expect(body.email).toBe(INVITEE);
    expect(logs.join('\n')).not.toContain(INVITEE);
    expect(logs.join('\n')).not.toContain(token);
  });
});
