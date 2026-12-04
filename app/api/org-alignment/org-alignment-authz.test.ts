/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase フェイクは PostgREST の形を緩く再現する */
jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/mfaGuard', () => ({
  requireAdminMfa: jest.fn(async () => ({ ok: true })),
}));
jest.mock('@/utils/supabase/org-alignment-stage-reflection-candidates-server', () => ({
  getPendingReflectionCandidates: jest.fn(async () => []),
  updateReflectionCandidateStatus: jest.fn(async () => ({ id: 'c1', status: 'accepted' })),
  createReflectionCandidates: jest.fn(async () => [{ id: 'c-new' }]),
}));
jest.mock('@/utils/supabase/org-alignment-shared-topics-server', () => ({
  getSharedTopicById: jest.fn(async () => ({
    id: 'topic-1',
    strategy_reflection: { stage3Status: '未反映', stage4Status: '未反映' },
  })),
  updateSharedTopicEditable: jest.fn(async () => ({})),
}));

import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import * as candidateWriters from '@/utils/supabase/org-alignment-stage-reflection-candidates-server';
import * as topicWriters from '@/utils/supabase/org-alignment-shared-topics-server';
import { POST as requestAlignment } from './cases/[id]/request-alignment/route';
import { PATCH as patchCandidates } from './shared/reflection-candidates/route';
import { PATCH as resetReflection } from './shared/topics/reset-reflection/route';
import { POST as createTopicCandidates } from './shared/topics/[id]/reflection-candidates/route';
import { PATCH as patchTopic } from './shared/topics/[id]/route';
import { PATCH as patchAdminRequest } from './admin/requests/[id]/route';
import { GET as listAdminRequestsRoute } from './admin/requests/route';
import { POST as createAdminSharedTopic } from './admin/shared-topics/route';

type Row = Record<string, any>;
type Write = { table: string; op: 'insert' | 'update' | 'delete'; payload?: Row };

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const ADMIN = 'user-admin';
const MANAGER = 'user-manager';
const MEMBER = 'user-member';
const OTHER_MEMBER = 'user-other-member';
const OUTSIDER = 'user-outsider';
const MULTI = 'user-multi';
const CASE_1 = 'case-1';
const CASE_B = 'case-b';
const TOPIC_1 = 'topic-1';
const REQUEST_1 = 'request-1';
const REQUEST_NAMED = 'request-named';
const CASE_NAMED = 'case-named';
const CASE_ANON_OWNED = 'case-anon-owned';
const CASE_OWN_NEW = 'case-own-new';
const CANDIDATE_1 = 'candidate-1';

const TOKENS: Record<string, string> = {
  'tok-admin': ADMIN,
  'tok-manager': MANAGER,
  'tok-member': MEMBER,
  'tok-other': OTHER_MEMBER,
  'tok-outsider': OUTSIDER,
  'tok-multi': MULTI,
};

function seedDb(): Record<string, Row[]> {
  return {
    // 所属の並び順は、複数所属時に requireMembership が先頭を選ぶ挙動の検証に使う
    company_members: [
      { company_id: COMPANY_A, user_id: MULTI, role: 'member', department_id: null },
      { company_id: COMPANY_B, user_id: MULTI, role: 'admin', department_id: null },
      { company_id: COMPANY_A, user_id: ADMIN, role: 'admin', department_id: null },
      { company_id: COMPANY_A, user_id: MANAGER, role: 'manager', department_id: null },
      { company_id: COMPANY_A, user_id: MEMBER, role: 'member', department_id: null },
      { company_id: COMPANY_A, user_id: OTHER_MEMBER, role: 'member', department_id: null },
    ],
    org_alignment_cases: [
      {
        id: CASE_1,
        company_id: COMPANY_A,
        created_by: MEMBER,
        visibility_mode: 'anonymous',
        status: 'generated',
      },
      {
        id: CASE_NAMED,
        company_id: COMPANY_A,
        created_by: MEMBER,
        visibility_mode: 'named',
        status: 'generated',
      },
      {
        id: CASE_OWN_NEW,
        company_id: COMPANY_A,
        created_by: MEMBER,
        visibility_mode: 'named',
        status: 'generated',
      },
      {
        id: CASE_ANON_OWNED,
        company_id: COMPANY_A,
        created_by: null,
        visibility_mode: 'anonymous',
        status: 'generated',
      },
      {
        id: CASE_B,
        company_id: COMPANY_B,
        created_by: 'user-b-member',
        visibility_mode: 'manager_only',
        status: 'generated',
      },
    ],
    auth_users: [
      { id: MEMBER, email: 'member@example.test', user_metadata: { name: '依頼した社員' } },
      { id: ADMIN, email: 'admin@example.test', user_metadata: { full_name: '管理者A' } },
    ],
    org_alignment_case_owners: [{ case_id: CASE_ANON_OWNED, user_id: MEMBER }],
    org_alignment_requests: [
      { id: REQUEST_1, company_id: COMPANY_A, case_id: CASE_1, status: 'pending', requested_by: MEMBER },
      { id: REQUEST_NAMED, company_id: COMPANY_A, case_id: CASE_NAMED, status: 'pending', requested_by: MEMBER },
    ],
    org_alignment_shared_topics: [{ id: TOPIC_1, company_id: COMPANY_A, status: 'published' }],
    org_alignment_stage_reflection_candidates: [
      { id: CANDIDATE_1, company_id: COMPANY_A, status: 'pending', shared_topic_id: TOPIC_1 },
    ],
  };
}

/** PostgREST に近い最小限の Supabase フェイク。書き込みは writes に記録する。 */
function createFakeAdmin(db: Record<string, Row[]>) {
  const writes: Write[] = [];
  const rows = (table: string) => (db[table] ??= []);

  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let inFilter: { col: string; values: unknown[] } | null = null;
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row = {};
    let mode: 'many' | 'one' = 'many';

    const matched = () =>
      rows(table).filter(
        (r) =>
          filters.every(([c, v]) => r[c] === v) &&
          (!inFilter || inFilter.values.includes(r[inFilter.col]))
      );

    const exec = async (): Promise<{ data: any; error: any }> => {
      if (op === 'select') {
        const found = matched().map((r) =>
          table === 'org_alignment_requests'
            ? { ...r, org_alignment_cases: rows('org_alignment_cases').find((c) => c.id === r.case_id) ?? null }
            : { ...r }
        );
        return { data: mode === 'one' ? found[0] ?? null : found, error: null };
      }
      writes.push({ table, op, payload });
      if (op === 'insert') {
        const row = { id: `new-${table}-${rows(table).length + 1}`, ...payload };
        rows(table).push(row);
        return { data: mode === 'one' ? { ...row } : [{ ...row }], error: null };
      }
      if (op === 'update') {
        const targets = matched();
        targets.forEach((r) => Object.assign(r, payload));
        const embedCase = (r: Row) =>
          table === 'org_alignment_requests'
            ? { ...r, org_alignment_cases: rows('org_alignment_cases').find((c) => c.id === r.case_id) ?? null }
            : { ...r };
        return { data: mode === 'one' ? embedCase(targets[0] ?? {}) : targets.map(embedCase), error: null };
      }
      const targets = matched();
      db[table] = rows(table).filter((r) => !targets.includes(r));
      return { data: targets, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (p: Row) => {
        op = 'insert';
        payload = p;
        return builder;
      },
      update: (p: Row) => {
        op = 'update';
        payload = p;
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (c: string, v: unknown) => {
        filters.push([c, v]);
        return builder;
      },
      in: (c: string, values: unknown[]) => {
        inFilter = { col: c, values };
        return builder;
      },
      is: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => {
        mode = 'one';
        return exec();
      },
      single: () => {
        mode = 'one';
        return exec();
      },
      then: (resolve: any, reject: any) => exec().then(resolve, reject),
    };
    return builder;
  };

  const auth = {
    getUser: async (token: string) =>
      TOKENS[token]
        ? { data: { user: { id: TOKENS[token] } }, error: null }
        : { data: { user: null }, error: { message: 'invalid token' } },
    admin: {
      getUserById: async (id: string) => {
        const user = (db.auth_users ?? []).find((row) => row.id === id);
        return user
          ? { data: { user: { ...user } }, error: null }
          : { data: { user: null }, error: { message: 'user not found' } };
      },
    },
  };

  return { client: { from, auth }, db, writes };
}

let fake: ReturnType<typeof createFakeAdmin>;

beforeEach(() => {
  jest.clearAllMocks();
  fake = createFakeAdmin(seedDb());
  (getSupabaseAdmin as jest.Mock).mockReturnValue(fake.client);
});

function request(url: string, token: string | null, method: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const URL_BASE = 'http://localhost/api/org-alignment';

const listAdminRequests = (token: string) =>
  listAdminRequestsRoute(request(`${URL_BASE}/admin/requests?companyId=${COMPANY_A}&status=all`, tokenOf[token], 'GET'));
const tokenOf: Record<string, string> = {
  [ADMIN]: 'tok-admin',
  [MANAGER]: 'tok-manager',
  [MEMBER]: 'tok-member',
  [OTHER_MEMBER]: 'tok-other',
  [OUTSIDER]: 'tok-outsider',
  [MULTI]: 'tok-multi',
};

function writesTo(table: string): Write[] {
  return fake.writes.filter((w) => w.table === table);
}

describe('組織変革ルーム：すり合わせ依頼（POST /cases/[id]/request-alignment）', () => {
  const SUMMARY = '送信内容の要約（テスト用）';
  const call = (userId: string, visibilityMode = 'named', caseId = CASE_1) =>
    requestAlignment(
      request(`${URL_BASE}/cases/${caseId}/request-alignment`, tokenOf[userId], 'POST', { visibilityMode, summary: SUMMARY }),
      { params: Promise.resolve({ id: caseId }) }
    );

  it('作成者本人は、自分のケースの依頼を作成できる', async () => {
    const res = await call(MEMBER, 'named', CASE_OWN_NEW);
    expect(res.status).toBe(201);
    expect(writesTo('org_alignment_requests').some((w) => w.op === 'insert')).toBe(true);
  });

  it('作成者列が空の匿名投稿でも、保護領域の所有者である本人は依頼できる', async () => {
    const res = await call(MEMBER, 'anonymous', CASE_ANON_OWNED);
    expect(res.status).toBe(201);
    const insert = writesTo('org_alignment_requests').find((w) => w.op === 'insert');
    expect(insert?.payload).toMatchObject({ requested_by: MEMBER, submitted_summary: SUMMARY });
  });

  it('保護領域の所有者でない社員は、他人の匿名投稿に依頼できない', async () => {
    const res = await call(OTHER_MEMBER, 'anonymous', CASE_ANON_OWNED);
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_requests')).toEqual([]);
  });

  it('会社の管理者も、他人の匿名投稿には依頼できない', async () => {
    const res = await call(ADMIN, 'anonymous');
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_requests')).toEqual([]);
    expect(caseUpdates()).toEqual([]);
  });

  it('会社の管理者は、他人の氏名付き投稿に依頼できる（公開範囲は現状のまま）', async () => {
    const res = await call(ADMIN, 'named', CASE_NAMED);
    expect(res.status).toBe(201);
  });

  it('送信内容（要約）が無い依頼は作らない', async () => {
    const res = await requestAlignment(
      request(`${URL_BASE}/cases/${CASE_NAMED}/request-alignment`, tokenOf[MEMBER], 'POST', { visibilityMode: 'named' }),
      { params: Promise.resolve({ id: CASE_NAMED }) }
    );
    expect(res.status).toBe(400);
    expect(writesTo('org_alignment_requests')).toEqual([]);
    expect(caseUpdates()).toEqual([]);
  });

  it('同じ依頼を再送しても、依頼は増えず、投稿も書き換えない', async () => {
    const res = await call(MEMBER, 'named', CASE_NAMED);
    expect(res.status).toBe(200);
    expect(writesTo('org_alignment_requests')).toEqual([]);
    expect(caseUpdates()).toEqual([]);
  });

  it('会社に所属しない利用者は、依頼を作成できず、ケースも書き換えられない', async () => {
    const res = await call(OUTSIDER);
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_cases')).toEqual([]);
  });

  const callCase = (caseId: string, userId: string, body: Record<string, unknown>) =>
    requestAlignment(
      request(`${URL_BASE}/cases/${caseId}/request-alignment`, tokenOf[userId], 'POST', body),
      { params: Promise.resolve({ id: caseId }) }
    );

  const caseUpdates = () => writesTo('org_alignment_cases').filter((w) => w.op === 'update');

  it('一般社員は、他人のケースに依頼を作成できず、ケースも書き換えられない', async () => {
    const res = await call(OTHER_MEMBER);
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_cases')).toEqual([]);
    expect(writesTo('org_alignment_requests')).toEqual([]);
  });

  it('一般社員は、他人のケースの公開範囲を変えなくても依頼できない', async () => {
    const res = await call(OTHER_MEMBER, 'anonymous');
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_requests')).toEqual([]);
  });

  it('管理職は、他人のケースに依頼を作成できない', async () => {
    const res = await call(MANAGER);
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_cases')).toEqual([]);
  });

  it('作成者本人は、自分のケースの公開範囲を変えて依頼できる', async () => {
    const res = await call(MEMBER, 'anonymous', CASE_OWN_NEW);
    expect(res.status).toBe(201);
    expect(caseUpdates()[0]?.payload).toMatchObject({ visibility_mode: 'anonymous', status: 'alignment_requested' });
  });

  it('管理者は、他人の氏名付き投稿に依頼できるが、公開範囲は変えられない', async () => {
    const res = await call(ADMIN, 'named', CASE_NAMED);
    expect(res.status).toBe(201);
    const payload = caseUpdates()[0]?.payload ?? {};
    expect(payload.status).toBe('alignment_requested');
    expect(payload).not.toHaveProperty('visibility_mode');
  });

  it('管理者は、本人の同意なく匿名投稿を実名公開へ変更できない', async () => {
    const res = await call(ADMIN, 'named');
    expect(res.status).toBe(403);
    expect(caseUpdates()).toEqual([]);
    expect(writesTo('org_alignment_requests')).toEqual([]);
  });

  it('不正な公開範囲は拒否し、何も書き換えない', async () => {
    const res = await call(MEMBER, 'public_everyone');
    expect(res.status).toBe(400);
    expect(caseUpdates()).toEqual([]);
  });

  it('body の企業IDが投稿の会社と一致しない場合は、投稿の存在を明かさず 404 にする', async () => {
    const res = await callCase(CASE_NAMED, ADMIN, { visibilityMode: 'named', summary: SUMMARY, companyId: COMPANY_B });
    expect(res.status).toBe(404);
    expect(caseUpdates()).toEqual([]);
  });

  it('複数企業に所属する利用者は、投稿の会社（A社）での所属で判定される（A社では一般社員）', async () => {
    const res = await callCase(CASE_1, MULTI, { visibilityMode: 'anonymous', summary: SUMMARY });
    expect(res.status).toBe(403);
    expect(caseUpdates()).toEqual([]);
  });

  it('複数企業に所属する利用者は、B社の投稿についてはB社の管理者として依頼できる（公開範囲は変えられない）', async () => {
    const res = await callCase(CASE_B, MULTI, { visibilityMode: 'manager_only', summary: SUMMARY });
    expect(res.status).toBe(201);
    expect(caseUpdates()[0]?.payload).not.toHaveProperty('visibility_mode');
  });
});

describe('組織変革ルーム：反映候補の承認・却下（PATCH /shared/reflection-candidates）', () => {
  const call = (userId: string) =>
    patchCandidates(
      request(
        `${URL_BASE}/shared/reflection-candidates?companyId=${COMPANY_A}`,
        tokenOf[userId],
        'PATCH',
        { id: CANDIDATE_1, status: 'accepted' }
      )
    );

  it('会社の管理者は、候補の状態を変更できる', async () => {
    const res = await call(ADMIN);
    expect(res.status).toBe(200);
    expect(candidateWriters.updateReflectionCandidateStatus).toHaveBeenCalledTimes(1);
  });

  it('所属しない利用者は、候補の状態を変更できない', async () => {
    const res = await call(OUTSIDER);
    expect(res.status).toBe(403);
    expect(candidateWriters.updateReflectionCandidateStatus).not.toHaveBeenCalled();
  });

  it.failing(
    '【要修正】一般社員は、候補の状態を変更できない（DB 側の方針は管理者のみ。現状は 200）',
    async () => {
      const res = await call(MEMBER);
      expect(res.status).toBe(403);
      expect(candidateWriters.updateReflectionCandidateStatus).not.toHaveBeenCalled();
    }
  );

  it.failing(
    '【要判断】管理職も、候補の状態を変更できない（DB 側の方針は管理者のみ。現状は 200）',
    async () => {
      const res = await call(MANAGER);
      expect(res.status).toBe(403);
      expect(candidateWriters.updateReflectionCandidateStatus).not.toHaveBeenCalled();
    }
  );
});

describe('組織変革ルーム：反映のリセット（PATCH /shared/topics/reset-reflection）', () => {
  const call = (userId: string) =>
    resetReflection(
      request(`${URL_BASE}/shared/topics/reset-reflection`, tokenOf[userId], 'PATCH', {
        shared_topic_id: TOPIC_1,
      })
    );

  it('会社の管理者は、反映をリセットできる', async () => {
    const res = await call(ADMIN);
    expect(res.status).toBe(200);
    expect(writesTo('org_alignment_stage_reflection_candidates').some((w) => w.op === 'update')).toBe(true);
  });

  it.failing(
    '【要修正】一般社員は、反映をリセットできない（現状は 200 で候補を書き換える）',
    async () => {
      const res = await call(MEMBER);
      expect(res.status).toBe(403);
      expect(writesTo('org_alignment_stage_reflection_candidates')).toEqual([]);
    }
  );
});

describe('組織変革ルーム：反映候補の作成（POST /shared/topics/[id]/reflection-candidates）', () => {
  const call = (userId: string) =>
    createTopicCandidates(
      request(`${URL_BASE}/shared/topics/${TOPIC_1}/reflection-candidates`, tokenOf[userId], 'POST', {
        target_stage: 'stage3',
      }),
      { params: { id: TOPIC_1 } }
    );

  it('会社の管理者は、反映候補を作成できる', async () => {
    const res = await call(ADMIN);
    expect(res.status).toBe(200);
    expect(candidateWriters.createReflectionCandidates).toHaveBeenCalledTimes(1);
  });

  it.failing(
    '【要修正】一般社員は、反映候補を作成できない（現状は 200 で候補を作成する）',
    async () => {
      const res = await call(MEMBER);
      expect(res.status).toBe(403);
      expect(candidateWriters.createReflectionCandidates).not.toHaveBeenCalled();
    }
  );
});

describe('組織変革ルーム：論点の編集（PATCH /shared/topics/[id]・管理者のみ）', () => {
  const call = (userId: string) =>
    patchTopic(
      request(`${URL_BASE}/shared/topics/${TOPIC_1}`, tokenOf[userId], 'PATCH', {
        alignment_result: '結論',
      }),
      { params: { id: TOPIC_1 } } as any
    );

  it.each([
    ['一般社員', MEMBER],
    ['管理職', MANAGER],
  ])('%s は論点を編集できず、403 になる', async (_label, userId) => {
    const res = await call(userId);
    expect(res.status).toBe(403);
    expect(topicWriters.updateSharedTopicEditable).not.toHaveBeenCalled();
  });

  it('管理者は、権限チェックを通過する（403 にならない）', async () => {
    const res = await call(ADMIN);
    expect(res.status).not.toBe(403);
  });
});

describe('組織変革ルーム：管理画面の依頼一覧（匿名の依頼者を返さない）', () => {
  it('匿名の依頼は、依頼者のID・名前・メールを一覧に含めない', async () => {
    const res = await listAdminRequests(ADMIN);
    expect(res.status).toBe(200);
    const body = await res.json();
    const anonymous = body.requests.find((r: any) => r.id === REQUEST_1);
    expect(anonymous.requestedBy).toBeNull();
    expect(anonymous.requesterName).toBeNull();
    expect(JSON.stringify(anonymous)).not.toContain('member@example.test');
    expect(JSON.stringify(anonymous)).not.toContain('依頼した社員');
  });

  it('実名の依頼は、依頼者の情報を一覧に含める', async () => {
    const res = await listAdminRequests(ADMIN);
    const body = await res.json();
    const named = body.requests.find((r: any) => r.id === REQUEST_NAMED);
    expect(named.requesterName).toBe('依頼した社員');
  });
});

describe('組織変革ルーム：管理画面の応答（匿名の依頼者を返さない）', () => {
  const patch = (id: string) =>
    patchAdminRequest(
      request(`${URL_BASE}/admin/requests/${id}`, tokenOf[ADMIN], 'PATCH', { status: 'resolved' }),
      { params: Promise.resolve({ id }) } as any
    );

  it('匿名の依頼では、依頼者のIDを応答に含めない', async () => {
    const res = await patch(REQUEST_1);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.request.requested_by).toBeNull();
    expect(body.request.org_alignment_cases).toBeUndefined();
  });

  it('実名の依頼では、依頼者のIDを返す（管理者は既存の範囲で確認できる）', async () => {
    const res = await patch(REQUEST_NAMED);
    const body = await res.json();
    expect(body.request.requested_by).toBe(MEMBER);
  });
});

describe('組織変革ルーム：管理画面の書き込み（管理者のみ）', () => {
  it('一般社員は、依頼のステータスを変更できない', async () => {
    const res = await patchAdminRequest(
      request(`${URL_BASE}/admin/requests/${REQUEST_1}`, tokenOf[MEMBER], 'PATCH', { status: 'resolved' }),
      { params: Promise.resolve({ id: REQUEST_1 }) } as any
    );
    expect(res.status).toBe(403);
  });

  it.each([
    ['一般社員', MEMBER],
    ['管理職', MANAGER],
  ])('%s は、論点ドラフトを作成できない', async (_label, userId) => {
    const res = await createAdminSharedTopic(
      request(`${URL_BASE}/admin/shared-topics`, tokenOf[userId], 'POST', { insightIndex: 0 })
    );
    expect(res.status).toBe(403);
    expect(writesTo('org_alignment_shared_topics')).toEqual([]);
  });
});

describe('組織変革ルーム：複数所属の利用者（companyId 省略時の判定）', () => {
  it('【現状の記録】複数所属の利用者は、所属の先頭の企業の権限で判定される（B社の管理者でも A社の一般社員として扱われる）', async () => {
    const res = await patchTopic(
      request(`${URL_BASE}/shared/topics/${TOPIC_1}`, tokenOf[MULTI], 'PATCH', {
        alignment_result: '結論',
      }),
      { params: { id: TOPIC_1 } } as any
    );
    expect(res.status).toBe(403);
  });
});
