jest.mock('server-only', () => ({}));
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
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { requireMembership } from '@/lib/server/rbacGuard';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { emptyTopicContent } from '@/lib/orgAlignment/topicPublication';
import { POST } from './route';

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
  rpc.mockResolvedValueOnce({ error: { code: '40001' } });
  expect((await publish()).status).toBe(409);
});
