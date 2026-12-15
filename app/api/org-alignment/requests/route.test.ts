/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

jest.mock('server-only', () => ({}));

const mockRpc = jest.fn();
jest.mock('@/lib/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({ rpc: mockRpc }),
}));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(async () => 'user-member'),
}));

import { POST } from './route';

const COMPANY = '00000000-0000-4000-8000-00000000c0de';
const SAVED = '2a3e6153-13e2-4d4d-870d-c97fb26cbfb0';

function request(body: unknown) {
  return new NextRequest('http://localhost/api/org-alignment/requests', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function baseBody(extra: Record<string, unknown> = {}) {
  return {
    companyId: COMPANY,
    clientKey: 'client-key-123456',
    visibilityMode: 'named',
    summary: '依頼の要約',
    requesterName: '山田',
    requesterDepartment: '営業',
    intake: { situationText: '状況' },
    aiResult: {
      title: 'タイトル',
      inputSummary: '要約',
      alignmentDraft: { facts: 'PRIVATE_FACTS', criteria: 'PRIVATE_CRITERIA', evidence: 'x', agreement: 'y' },
    },
    ...extra,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRpc.mockResolvedValue({ data: { requestId: 'r1', caseId: 'c1', duplicate: false }, error: null });
});

describe('依頼APIは、すり合わせ文をサーバー側で除外してからRPCに渡す', () => {
  it('クライアントが alignmentDraft を送ってきても、RPCの aiResult には含めない', async () => {
    const res = await POST(request(baseBody()));
    expect(res.status).toBe(201);
    const args = mockRpc.mock.calls[0][1];
    expect(args.p_case.aiResult).toEqual({ title: 'タイトル', inputSummary: '要約' });
    expect(JSON.stringify(args)).not.toContain('PRIVATE_FACTS');
  });

  it('保存済み下書きからの依頼は、同じケースIDをRPCに渡す', async () => {
    await POST(request(baseBody({ savedCaseId: SAVED })));
    expect(mockRpc.mock.calls[0][1].p_case.savedCaseId).toBe(SAVED);
  });

  it('RPCの応答には、すり合わせ文を含めない', async () => {
    const res = await POST(request(baseBody()));
    const json = await res.json();
    expect(JSON.stringify(json)).not.toContain('PRIVATE_FACTS');
    expect(Object.keys(json).sort()).toEqual(['caseId', 'duplicate', 'ok', 'requestId']);
  });
});
