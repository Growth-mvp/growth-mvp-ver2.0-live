jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(async () => 'actor'),
  requireMembership: jest.fn(),
}));
jest.mock('@/lib/server/mfaGuard', () => ({ requireAdminMfa: jest.fn() }));
jest.mock('@/lib/stage4/plan/documentScreenFlag', () => ({ isStage4DocumentScreenEnabled: jest.fn(() => true) }));

import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { requireAdminMfa } from '@/lib/server/mfaGuard';
import { requireMembership } from '@/lib/server/rbacGuard';
import { GET, POST } from './route';

const companyId = '10000000-0000-4000-8000-000000000001';
const topicId = '10000000-0000-4000-8000-000000000002';
const candidateId = '10000000-0000-4000-8000-000000000003';
const strategyId = '10000000-0000-4000-8000-000000000004';
const publishedAt = '2026-12-04T04:00:00.000000+00:00';
const endpoint = `http://localhost/api/org-alignment/stage-handoffs?companyId=${companyId}`;
const rpc = jest.fn();
const from = jest.fn();

const send = { action: 'send', stage: 'stage3', topicId, publishedAt };
const adopt = { action: 'adopt', stage: 'stage4', candidateId, strategyId, projectId: 'saved', publishedAt };
const post = (body: object) => POST(new NextRequest(endpoint, { method: 'POST', body: JSON.stringify(body) }));

function query(data: unknown) {
  return {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), not: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(), order: jest.fn().mockReturnThis(), maybeSingle: jest.fn().mockResolvedValue({ data }),
    then: (resolve: (result: { data: unknown }) => void) => resolve({ data }),
  };
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: candidateId });
  from.mockReset();
  (requireAdminMfa as jest.Mock).mockResolvedValue({ ok: true, userId: 'actor' });
  (requireMembership as jest.Mock).mockResolvedValue({ role: 'admin' });
  (getSupabaseAdmin as jest.Mock).mockReturnValue({ rpc, from });
});

test('MFAと対象会社の管理者権限が確認できたときだけ、確認済みの公開版を送る', async () => {
  (requireAdminMfa as jest.Mock).mockResolvedValueOnce({ ok: false, status: 403, error: 'mfa_required' });
  expect((await post(send)).status).toBe(403);
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  expect((await post(send)).status).toBe(403);
  (requireMembership as jest.Mock).mockResolvedValueOnce(null);
  expect((await post(send)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
  expect(await (await post(send)).json()).toEqual({ candidateId });
  expect(rpc).toHaveBeenCalledWith('org_alignment_send_stage_handoff', {
    p_company: companyId, p_actor: 'actor', p_topic: topicId, p_stage: 'stage3', p_published_at: publishedAt,
  });
});

test('管理職は採用先を記録でき、社員は記録できない。未保存の計画は案内を返す', async () => {
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'member' });
  expect((await post(adopt)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  rpc.mockResolvedValueOnce({ error: { code: 'PT409', message: 'plan_not_saved' } });
  const response = await post(adopt);
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain('実行計画を保存');
  expect(rpc).toHaveBeenCalledWith('org_alignment_adopt_stage_handoff', {
    p_company: companyId, p_actor: 'actor', p_candidate: candidateId, p_stage: 'stage4', p_strategy: strategyId,
    p_project: 'saved', p_document_plan: true, p_source_published_at: publishedAt,
  });
});

test('対応方法の決定は管理職以上、見送りの再検討は管理者だけができ、入力不足は保存しない', async () => {
  const dispose = { action: 'dispose', stage: 'stage3', candidateId, disposition: 'deferred', reason: ' 次期に検討 ', publishedAt };
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'member' });
  expect((await post(dispose)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  expect((await post(dispose)).status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith('org_alignment_dispose_stage_handoff', {
    p_company: companyId, p_actor: 'actor', p_stage: 'stage3', p_candidate: candidateId, p_disposition: 'deferred',
    p_reason: '次期に検討', p_owner: null, p_due_date: null, p_source_published_at: publishedAt,
  });
  expect((await post({ ...dispose, reason: '   ' })).status).toBe(400);
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  expect((await post({ ...dispose, disposition: 'routine', owner: '' })).status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith('org_alignment_dispose_stage_handoff', expect.objectContaining({ p_owner: '' }));
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  rpc.mockResolvedValueOnce({ error: { code: '22023', message: 'owner_required' } });
  expect((await post({ ...dispose, disposition: 'routine' })).status).toBe(400);
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  rpc.mockResolvedValueOnce({ error: { code: 'PT409', message: 'already_processed' } });
  const conflict = await post(dispose);
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).error).toContain('別の対応方法');

  const reopen = { action: 'reopen', stage: 'stage3', candidateId, publishedAt };
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'manager' });
  expect((await post(reopen)).status).toBe(403);
  (requireMembership as jest.Mock).mockResolvedValueOnce({ role: 'admin' });
  expect((await post(reopen)).status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith('org_alignment_reopen_stage_handoff', expect.objectContaining({
    p_candidate: candidateId, p_source_published_at: publishedAt,
  }));
});

test('公開版から外れた文章と担当は、候補APIからも表示しない', async () => {
  const rows = query([{ status: 'pending', source_published_at: 'previous', title: '前の題名', summary: '削除した説明',
    owner: '削除した担当', due_date: '2027-01-20', org_alignment_shared_topics: { title: '現在の題名', published_at: publishedAt } }]);
  from.mockReturnValue(rows);
  (requireMembership as jest.Mock).mockResolvedValue({ role: 'member' });
  const response = await GET(new NextRequest(`${endpoint}&topicId=${topicId}`));
  expect(await response.json()).toMatchObject({ canSend: false, candidates: [
    { title: '現在の題名', summary: '', owner: null, due_date: null },
  ] });
  expect(rows.eq).toHaveBeenCalledWith('org_alignment_shared_topics.publication_state', 'published');
  expect(rows.eq).toHaveBeenCalledWith('org_alignment_shared_topics.company_id', companyId);
});

test('採用済みの候補は通常一覧に出さず、採用先リンクで開いた候補だけ表示する', async () => {
  const adoptedId = '10000000-0000-4000-8000-000000000005';
  const destination = { strategyId, projectId: 'saved', projectTitle: '書類のある施策', departmentName: '業務部' };
  const rows = [
    { id: candidateId, status: 'pending', source_published_at: publishedAt, target_stage: 'stage3', title: '未処理', shared_topic_id: topicId,
      org_alignment_shared_topics: { title: '論点', published_at: publishedAt } },
    { id: adoptedId, status: 'accepted', source_published_at: publishedAt, target_stage: 'stage3', title: '採用済み', shared_topic_id: topicId,
      adopted_destination: destination, org_alignment_shared_topics: { title: '論点', published_at: publishedAt } },
  ];
  const strategy = query({ departments: [] });
  const candidates = query(rows);
  from.mockImplementation((table: string) => (table === 'strategy_data' ? strategy : candidates));
  (requireMembership as jest.Mock).mockResolvedValue({ role: 'member' });

  const plain = await GET(new NextRequest(`${endpoint}&stage=stage3&strategyId=${strategyId}`));
  expect((await plain.json()).candidates.map((c: { id: string }) => c.id)).toEqual([candidateId]);
  const linked = await GET(new NextRequest(`${endpoint}&stage=stage3&strategyId=${strategyId}&candidateId=${adoptedId}`));
  expect((await linked.json()).candidates.map((c: { id: string }) => c.id)).toEqual([candidateId, adoptedId]);
});

test('STAGE4では、表示中の戦略で保存された文書のあるプロジェクトだけを採用先にできる', async () => {
  const strategy = query({ departments: [{ name: '業務部', projects: [
    { id: 'saved', title: '書類のある施策' }, { id: 'unsaved', title: '書類のない施策' },
    { id: 'stopped', title: '中止した施策', lifecycle: { status: 'STOPPED' } },
  ] }] });
  const candidates = query([{ status: 'pending', source_published_at: publishedAt, org_alignment_shared_topics: { published_at: publishedAt } }]);
  const docs = query([{ project_id: 'saved' }]);
  const tables: Record<string, ReturnType<typeof query>> = {
    strategy_data: strategy, org_alignment_stage_reflection_candidates: candidates, stage4_plan_documents: docs,
  };
  from.mockImplementation((table: string) => tables[table]);
  const response = await GET(new NextRequest(`${endpoint}&stage=stage4&strategyId=${strategyId}`));
  expect(response.status).toBe(200);
  expect((await response.json()).projects).toEqual([
    { projectId: 'saved', projectTitle: '書類のある施策', departmentName: '業務部', canLink: true },
    { projectId: 'unsaved', projectTitle: '書類のない施策', departmentName: '業務部', canLink: false },
  ]);
  expect(docs.eq).toHaveBeenCalledWith('status', 'DRAFT');
  expect(docs.eq).toHaveBeenCalledWith('company_id', companyId);
  expect(docs.eq).toHaveBeenCalledWith('strategy_id', strategyId);
});
