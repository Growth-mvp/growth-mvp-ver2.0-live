jest.mock('server-only', () => ({}));
jest.mock('openai', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(async () => 'actor'),
  requireMembership: jest.fn(),
}));
jest.mock('@/lib/server/mfaGuard', () => ({ requireAdminMfa: jest.fn() }));
jest.mock('@/utils/supabase/org-alignment-publication-privacy', () => ({
  ...jest.requireActual('@/utils/supabase/org-alignment-publication-privacy'),
  requestPublicationIds: jest.fn(async () => ['author']),
}));

import { NextRequest } from 'next/server';
import OpenAI from 'openai';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { requireMembership } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { emptyTopicContent } from '@/lib/orgAlignment/topicPublication';
import { GET, POST } from './route';

const companyId = '10000000-0000-4000-8000-000000000001';
const topicId = '10000000-0000-4000-8000-000000000002';
const original = { ...emptyTopicContent, title: '受付基準の見直し', summary: '受付後の処理が部署ごとに異なる',
  companyAxis: '同じ条件で判断する', decision: '受付手順を統一する' };
const rpc = jest.fn();
const getUserById = jest.fn();

function publish(overrides: Record<string, unknown> = {}) {
  const body = { action: 'publish', topicId, revision: 0, reviewed: true, content: original, ...overrides };
  return POST(new NextRequest(`http://localhost/api/org-alignment/admin/topic-publications?companyId=${companyId}`, {
    method: 'POST', body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: 1 });
  getUserById.mockReset().mockResolvedValue({ data: { user: { email: 'private@example.com', user_metadata: { name: '架空 太郎' } } } });
  (requireMembership as jest.Mock).mockResolvedValue({ role: 'admin' });
  (requireAdminMfa as jest.Mock).mockResolvedValue({ ok: true });
  const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { request_id: 'request' } }) };
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ rpc, from: () => query, auth: { admin: { getUserById } } });
});

test('管理者でもMFAが必要で、社員はMFAを通っても公開できない', async () => {
  (requireAdminMfa as jest.Mock).mockResolvedValueOnce({ ok: false, status: 403, error: 'mfa_required' });
  expect((await publish()).status).toBe(403);
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'member' });
  expect((await publish()).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
});

test('公開確認と正しい期限を検査する', async () => {
  expect((await publish({ reviewed: false })).status).toBe(400);
  expect((await publish({ content: { ...original, actionTitle: '確認する', actionOwner: '経営企画', actionDueDate: '2027-02-30' } })).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

test('未対応の依頼も生成でき、AI失敗時・匿名化未確認時は保存しない。保存は公開と別操作', async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  const generate = jest.fn().mockResolvedValue({ choices: [{ message: { content: JSON.stringify(original) } }] });
  (OpenAI as unknown as jest.Mock).mockImplementation(() => ({ chat: { completions: { create: generate } } }));
  const body = { action: 'generate_from_request', requestId: topicId, sourceText: '業務の優先度を確認する', sanitizedConfirmed: true, expectedRevision: null };
  const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { id: topicId, status: 'pending' } }) };
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ rpc, from: () => query, auth: { admin: { getUserById } } });
  try {
    expect((await publish({ ...body, sanitizedConfirmed: false })).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
    generate.mockRejectedValueOnce(new Error('model unavailable'));
    expect((await publish(body)).status).toBe(502);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { topicId, revision: 1 } });
    expect(await (await publish(body)).json()).toEqual({ topicId, revision: 1, content: original });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('org_alignment_store_generated_topic', {
      p_company: companyId, p_actor: 'actor', p_request: topicId, p_expected_revision: null, p_content: original,
    });
    rpc.mockResolvedValueOnce({ error: { code: 'PT409' } });
    expect((await publish(body)).status).toBe(409);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test('旧画面が依頼を開いても空の下書きを保存しない', async () => {
  const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: { topic_id: topicId } }) };
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ rpc, from: () => query });
  const open = () => publish({ action: 'create', requestId: topicId });
  expect((await open()).status).toBe(409);
  expect(await (await open()).json()).toEqual({ topicId });
  expect(rpc).not.toHaveBeenCalled();
});

test('最新の一覧に含まれない依頼も、会社と依頼を指定して保存済みの論点を開く', async () => {
  const requested = { topic_id: 'older-topic', request_id: topicId };
  const query = {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockResolvedValue({ data: [{ topic_id: 'recent', request_id: 'other' }] }),
    maybeSingle: jest.fn().mockResolvedValue({ data: requested }),
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ rpc, from: () => query });
  const response = await GET(new NextRequest(`http://localhost/api/org-alignment/admin/topic-publications?companyId=${companyId}&requestId=${topicId}`));
  expect((await response.json()).drafts).toContainEqual(requested);
  expect(query.eq).toHaveBeenCalledWith('company_id', companyId);
  expect(query.eq).toHaveBeenCalledWith('request_id', topicId);
  expect(rpc).not.toHaveBeenCalled();
});

test('依頼者のメールや名前を含む場合と、本人情報を照合できない場合は公開しない', async () => {
  expect((await publish({ content: { ...original, decision: '連絡先は ＰＲＩＶＡＴＥ@example.com' } })).status).toBe(400);
  expect((await publish({ content: { ...original, summary: '架空太郎さんとの打ち合わせ' } })).status).toBe(400);
  getUserById.mockResolvedValueOnce({ error: new Error('service error') });
  expect((await publish()).status).toBe(503);
  expect(rpc).not.toHaveBeenCalled();
});

test('確認した版を保存し、競合した場合は再読み込みを案内する', async () => {
  expect((await publish()).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith('org_alignment_save_topic_draft', {
    p_company: companyId, p_actor: 'actor', p_topic: topicId, p_revision: 0, p_action: 'publish', p_content: original,
  });
  rpc.mockResolvedValueOnce({ error: { code: 'PT409' } });
  expect((await publish()).status).toBe(409);
});

test('元の依頼が残っていない下書きは、DBが拒否したら公開せず案内する', async () => {
  rpc.mockResolvedValueOnce({ error: { code: 'P0002' } });
  const response = await publish();
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe('元の依頼が残っていないため、この下書きは公開できません。');
});

test('依頼のない手動の論点は、会社内の投稿者・依頼者の情報と照合する', async () => {
  const tables: Record<string, { data: unknown; error?: unknown }> = {
    org_alignment_topic_drafts: { data: { request_id: null } },
    org_alignment_cases: { data: [{ id: 'case-1', created_by: 'poster' }] },
    org_alignment_requests: { data: [{ id: 'request-1', case_id: 'case-1', requested_by: 'requester' }] },
    org_alignment_case_owners: { data: [] },
    org_alignment_request_requesters: { data: [] },
  };
  const identities: Record<string, { email: string; user_metadata: { name: string } }> = {
    poster: { email: 'poster@example.com', user_metadata: { name: '投稿者 太郎' } },
    requester: { email: 'requester@example.com', user_metadata: { name: '依頼者 花子' } },
  };
  getUserById.mockImplementation(async (id: string) => ({ data: { user: identities[id] ?? null } }));
  const chain = (result: { data: unknown; error?: unknown }) => {
    const link: Record<string, unknown> = {
      select: () => link, eq: () => link, in: () => link,
      maybeSingle: async () => result,
      then: (resolve: (value: unknown) => unknown) => resolve(result),
    };
    return link;
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValueOnce({
    rpc, auth: { admin: { getUserById } }, from: (table: string) => chain(tables[table] ?? { data: [] }),
  });
  expect((await publish({ content: { ...original, summary: '投稿者 太郎さんの件' } })).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();

  (getSupabaseAdmin as jest.Mock).mockReturnValueOnce({
    rpc, auth: { admin: { getUserById } }, from: (table: string) => chain(tables[table] ?? { data: [] }),
  });
  expect((await publish()).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith('org_alignment_save_topic_draft', expect.objectContaining({ p_action: 'publish' }));
});
