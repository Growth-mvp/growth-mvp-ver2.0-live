/* eslint-disable @typescript-eslint/no-explicit-any -- DB モックの型は意図的に緩く定義している */
jest.mock('server-only', () => ({}));
const mockHeaderState: { authorization: string | null; tokenValid: boolean } = { authorization: 'Bearer test-token', tokenValid: true };
jest.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers();
    if (mockHeaderState.authorization) h.set('authorization', mockHeaderState.authorization);
    return h;
  },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

import { NextRequest } from 'next/server';
import { GET } from './route';
import { createClient } from '@supabase/supabase-js';

const USER = '99999999-9999-4999-8999-999999999999';
const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const COMPANY_C = '33333333-3333-4333-8333-333333333333';

type Call = { table: string; filters: Record<string, unknown> };

type MockData = {
  memberRole?: string;
  strategy?: { id: string; departments: unknown[] } | null;
  rows?: Record<string, unknown[]>;
};

function makeAdmin(memberships: string[], mock: MockData = {}) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const builder: any = new Proxy(
      {},
      {
        get(_target, prop: string) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => void) => {
              calls.push({ table, filters: { ...filters } });
              resolve({ data: mock.rows?.[table] ?? [], error: null, count: 0 });
            };
          }
          if (prop === 'maybeSingle' || prop === 'single') {
            return async () => {
              calls.push({ table, filters: { ...filters } });
              if (table === 'company_members') {
                const hit = memberships.includes(filters.company_id as string);
                return {
                  data: hit ? { company_id: filters.company_id, role: mock.memberRole ?? 'member', department_id: null, user_id: USER } : null,
                  error: null,
                };
              }
              if (table === 'strategy_data') return { data: mock.strategy ?? null, error: null };
              return { data: null, error: null };
            };
          }
          return (col?: string, val?: unknown) => {
            if (prop === 'eq' && typeof col === 'string') filters[col] = val;
            return builder;
          };
        },
      },
    );
    return builder;
  };
  return {
    calls,
    auth: {
      getUser: async () =>
        mockHeaderState.tokenValid
          ? { data: { user: { id: USER } }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } },
    },
    from,
  };
}

function request(companyId?: string) {
  const qs = companyId ? `?companyId=${companyId}` : '';
  return new NextRequest(`http://localhost/api/stage5/execution-summary${qs}`);
}

describe('GET /api/stage5/execution-summary', () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  });

  it('単一会社: 所属する会社IDで集計し、所属確認は会社IDとユーザーIDの両方で絞る', async () => {
    const admin = makeAdmin([COMPANY_A]);
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_A));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    const membershipCall = admin.calls.find((c) => c.table === 'company_members');
    expect(membershipCall?.filters).toEqual({ user_id: USER, company_id: COMPANY_A });
  });

  it('複数会社: 指定した会社B のデータだけを集計し、他社の会社IDでは取得しない', async () => {
    const admin = makeAdmin([COMPANY_A, COMPANY_B]);
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_B));
    expect(res.status).toBe(200);
    const scoped = admin.calls.filter((c) => c.table !== 'company_members' && 'company_id' in c.filters);
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((c) => c.filters.company_id === COMPANY_B)).toBe(true);
    expect(admin.calls.some((c) => c.filters.company_id === COMPANY_A)).toBe(false);
  });

  it('複数会社: 所属のない会社IDは403で、集計クエリを実行しない', async () => {
    const admin = makeAdmin([COMPANY_A, COMPANY_B]);
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_C));
    expect(res.status).toBe(403);
    expect(admin.calls.some((c) => c.table === 'okrs')).toBe(false);
  });

  it('会社IDがない、または不正な場合は400', async () => {
    const admin = makeAdmin([COMPANY_A]);
    (createClient as jest.Mock).mockReturnValue(admin);
    expect((await GET(request())).status).toBe(400);
    expect((await GET(request('not-a-uuid'))).status).toBe(400);
  });
});

describe('GET /api/stage5/execution-summary：TOPの更新と議事録の権限', () => {
  const DEPT = 'dept-1';
  const PROJ = 'proj-1';
  const OWNER = 'owner-user';
  const STRATEGY = 'strategy-1';
  const OTHER = 'other-user';
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now - offsetMs).toISOString();

  const strategy = {
    id: STRATEGY,
    departments: [{
      id: DEPT,
      name: '営業部',
      projects: [{
        id: PROJ,
        title: '新規開拓',
        ownerUserId: OWNER,
        financeActuals: [{ itemKey: 'rev', ym: '2026-12', amountYen: 1000, recordedAt: iso(3 * 60_000), createdAt: iso(3 * 60_000) }],
        okrsV2: [],
      }],
    }],
  };

  const meetingRows = [
    {
      department_id: DEPT, project_id: PROJ, participant_ids: [USER], updated_at: iso(2 * 60_000),
      minutes: { progress: '', decisions: '価格を改定する', nextActions: '', helpRequest: '', nextMeeting: '' },
    },
    {
      department_id: DEPT, project_id: PROJ, participant_ids: [OTHER], updated_at: iso(60_000),
      minutes: { progress: '', decisions: '管理者だけに見える議事', nextActions: '', helpRequest: '', nextMeeting: '' },
    },
  ];

  const originalFlag = process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS;
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = 'true';
  });
  afterAll(() => {
    if (originalFlag === undefined) delete process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS;
    else process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = originalFlag;
  });

  async function updatesFor(mock: MockData) {
    const admin = makeAdmin([COMPANY_A], { strategy, rows: { stage5_project_meetings: meetingRows }, ...mock });
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_A));
    expect(res.status).toBe(200);
    return { admin, list: (await res.json()).data.recentProjectUpdates as Array<{ latestUpdateType: string; latestSummary: string | null }> };
  }

  it('参加していない一般社員には議事録を表示せず、財務実績の更新だけを表示する', async () => {
    const { list } = await updatesFor({ memberRole: 'member', rows: { stage5_project_meetings: [meetingRows[1]] } });
    expect(list.map((u) => u.latestUpdateType)).toEqual(['finance']);
    expect(JSON.stringify(list)).not.toContain('管理者だけに見える議事');
  });

  it('参加者は自分が参加した議事録だけを、同じプロジェクトの最新更新として表示する', async () => {
    const { list } = await updatesFor({ memberRole: 'member' });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ latestUpdateType: 'minutes', latestSummary: '価格を改定する' });
    expect(JSON.stringify(list)).not.toContain('管理者だけに見える議事');
  });

  it('管理者は参加者でなくても確定議事録を閲覧できる', async () => {
    const { list } = await updatesFor({ memberRole: 'admin' });
    expect(list[0]).toMatchObject({ latestUpdateType: 'minutes', latestSummary: '管理者だけに見える議事' });
  });

  it('議事録は会社・戦略・公開済みで絞り込んで取得する', async () => {
    const { admin } = await updatesFor({ memberRole: 'admin' });
    const meetingCall = admin.calls.find((c) => c.table === 'stage5_project_meetings');
    expect(meetingCall?.filters).toMatchObject({ company_id: COMPANY_A, strategy_id: STRATEGY, status: 'published' });
  });

  it('議事録の機能が無効な環境では議事録を取得せず、表示もしない', async () => {
    process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = 'false';
    try {
      const { admin, list } = await updatesFor({ memberRole: 'admin' });
      expect(admin.calls.some((c) => c.table === 'stage5_project_meetings')).toBe(false);
      expect(list.map((u) => u.latestUpdateType)).toEqual(['finance']);
    } finally {
      process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = 'true';
    }
  });
});

describe('GET /api/stage5/execution-summary：認証', () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  });
  afterEach(() => {
    mockHeaderState.authorization = 'Bearer test-token';
    mockHeaderState.tokenValid = true;
  });

  it('トークンがない場合は401で、どのテーブルも読まない', async () => {
    mockHeaderState.authorization = null;
    const admin = makeAdmin([COMPANY_A]);
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_A));
    expect(res.status).toBe(401);
    expect(admin.calls).toHaveLength(0);
  });

  it('トークンが無効・期限切れの場合は401で、どのテーブルも読まない', async () => {
    mockHeaderState.tokenValid = false;
    const admin = makeAdmin([COMPANY_A]);
    (createClient as jest.Mock).mockReturnValue(admin);
    const res = await GET(request(COMPANY_A));
    expect(res.status).toBe(401);
    expect(admin.calls).toHaveLength(0);
  });
});
