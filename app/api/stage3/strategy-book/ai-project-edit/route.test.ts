jest.mock('server-only', () => ({}));
const mockLoadAccess = jest.fn();
const mockLoadWorkspace = jest.fn();
const mockSaveWorkspace = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/server/stage3Adjustment', () => ({ loadStrategyAccess: (...args: unknown[]) => mockLoadAccess(...args) }));
jest.mock('@/lib/server/stage3StrategyBook', () => ({
  loadWorkspace: (...args: unknown[]) => mockLoadWorkspace(...args),
  saveWorkspace: (...args: unknown[]) => mockSaveWorkspace(...args),
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({}) }));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

import { POST } from './route';
import { emptyWorkspaceState } from '@/lib/cascade/stage3StrategyBook';

const IDS = { companyId: '11111111-1111-4111-8111-111111111111', strategyId: '22222222-2222-4222-8222-222222222222' };
const department = { id: 'd1', name: '宅配事業', projects: [{ id: 'p1', title: '配送網の再設計', reason: '地域配送を改善する', hypothesis: '需要予測で効率化する', description: '配送ルートを見直す' }] };
const body = { ...IDS, expectedRevision: 8, departmentName: '宅配事業', departmentKey: 'id:d1', projectId: 'p1', field: 'reason', before: '地域配送を改善する', after: '地域の小口需要に応える' };
const request = (value: unknown) => new Request('http://localhost/api/stage3/strategy-book/ai-project-edit', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token' }, body: JSON.stringify(value),
});
let stored: { version: number; state: ReturnType<typeof emptyWorkspaceState> };

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadAccess.mockResolvedValue({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [department] } });
  stored = { version: 4, state: emptyWorkspaceState() };
  mockLoadWorkspace.mockImplementation(async () => ({ ok: true, workspace: stored }));
  mockSaveWorkspace.mockImplementation(async (_admin: unknown, args: { expectedVersion: number; state: ReturnType<typeof emptyWorkspaceState> }) => {
    stored = { version: args.expectedVersion + 1, state: args.state };
    return { ok: true, version: stored.version };
  });
});

describe('STAGE3施策のAI作業版編集', () => {
  it('承認済みの文章を作業版へ保存し、他の項目と正式データを保つ', async () => {
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    const saved = mockSaveWorkspace.mock.calls[0][1];
    expect(saved).toMatchObject({ companyId: IDS.companyId, strategyId: IDS.strategyId, expectedVersion: 4, userId: 'u1' });
    expect(saved.state.projectEdits).toEqual([{
      departmentKey: 'id:d1', projectId: 'p1',
      base: { title: '配送網の再設計', reason: '地域配送を改善する', hypothesis: '需要予測で効率化する', description: '配送ルートを見直す' },
      fields: { title: '配送網の再設計', reason: '地域の小口需要に応える', hypothesis: '需要予測で効率化する', description: '配送ルートを見直す' },
    }]);
    expect(department.projects[0].reason).toBe('地域配送を改善する');
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'stage3_ai_project_work_draft_saved' }));
  });

  it('役割・戦略版・対象施策・変更前値が異なる場合は保存しない', async () => {
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'member', revision: 8, departments: [department] } });
    expect((await POST(request(body))).status).toBe(403);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 9, departments: [department] } });
    expect((await POST(request(body))).status).toBe(409);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [{ ...department, projects: [{ ...department.projects[0], reason: '更新済み' }] }] } });
    expect((await POST(request(body))).status).toBe(409);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
  });

  it('すでに別の作業版編集があれば before の不一致を検出し、競合時は成功扱いしない', async () => {
    const current = { ...emptyWorkspaceState(), projectEdits: [{ ...body, fields: { title: '配送網の再設計', reason: '別の作業版', hypothesis: '需要予測で効率化する', description: '配送ルートを見直す' }, base: { title: '配送網の再設計', reason: '地域配送を改善する', hypothesis: '需要予測で効率化する', description: '配送ルートを見直す' } }] };
    stored = { version: 4, state: current };
    expect((await POST(request(body))).status).toBe(409);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
    stored = { version: 4, state: emptyWorkspaceState() };
    mockSaveWorkspace.mockResolvedValue({ ok: false, status: 409, error: 'version_conflict' });
    expect((await POST(request(body))).status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('名称の重複は正式データと他の作業版の両方で拒否する', async () => {
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: {
      userId: 'u1', role: 'manager', revision: 8,
      departments: [{ ...department, projects: [...department.projects, { id: 'p2', title: '配送改善' }] }],
    } });
    expect((await POST(request({ ...body, field: 'title', before: '配送網の再設計', after: '配送改善' }))).status).toBe(409);

    const state = emptyWorkspaceState();
    state.projectEdits.push({
      departmentKey: 'id:d1', projectId: 'p2',
      base: { title: '別施策', reason: null, hypothesis: null, description: null },
      fields: { title: '配送改善', reason: null, hypothesis: null, description: null },
    });
    stored = { version: 4, state };
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: {
      userId: 'u1', role: 'manager', revision: 8,
      departments: [{ ...department, projects: [...department.projects, { id: 'p2', title: '別施策' }] }],
    } });
    expect((await POST(request({ ...body, field: 'title', before: '配送網の再設計', after: '配送改善' }))).status).toBe(409);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
  });
});

describe('新規候補施策', () => {
  const candidateId = 'np-12345678';
  const setup = () => {
    const state = emptyWorkspaceState();
    state.drafts = [{ draftId: 'draft-test', kind: 'initial', version: 1, createdAt: '2026-12-05', departments: [{ id: 'd1', name: department.name, projects: [{ id: 'candidate-p1', title: '新候補', reason: '旧目的' }] }], newProjects: [{ candidateId, departmentKey: 'id:d1', project: { id: 'candidate-p1', title: '新候補', reason: '旧目的' } }] }];
    state.projectSelections = [{ candidateId, departmentKey: 'id:d1', departmentName: department.name, title: '新候補', decision: 'pending' }];
    stored = { version: 4, state };
  };
  const candidateBody = () => ({ ...body, projectId: candidateId, candidateVersion: 4, before: '旧目的', after: '新目的' });
  it('候補だけを編集し、IDと未判断の採否を維持して保存する', async () => {
    setup();
    expect((await POST(request(candidateBody()))).status).toBe(200);
    expect(stored.state.drafts[0].newProjects[0]).toMatchObject({ candidateId, userEdited: true, project: { id: 'candidate-p1', reason: '新目的' } });
    expect(stored.state.projectSelections[0].decision).toBe('pending');
    expect(stored.state.projectEdits).toEqual([]);
  });
  it('古い版、変更前値違い、名称重複、保存失敗を拒否する', async () => {
    setup();
    for (const patch of [{ candidateVersion: 3 }, { before: '別' }, { field: 'title', before: '新候補', after: department.projects[0].title }]) {
      expect((await POST(request({ ...candidateBody(), ...patch }))).status).toBe(409);
    }
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
    mockSaveWorkspace.mockResolvedValue({ ok: false, status: 500, error: 'save_failed' });
    expect((await POST(request(candidateBody()))).status).toBe(500);
  });
});
