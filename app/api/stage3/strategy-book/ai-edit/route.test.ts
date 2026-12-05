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

let storedWorkspace: { version: number; state: ReturnType<typeof emptyWorkspaceState> };

const department = { id: 'd1', name: '宅配事業', mission: '地域へ新聞を届ける', strategicRole: '地域の情報を届ける', missionDescription: '地域の生活を支える配送網を整える', currentPosition: '地域の配送網を構築中', keyIssues: ['顧客の小口需要に応える'], projects: [] };
const body = {
  companyId: '11111111-1111-4111-8111-111111111111',
  strategyId: '22222222-2222-4222-8222-222222222222',
  expectedRevision: 8,
  departmentName: '宅配事業',
  departmentKey: 'id:d1',
  before: '地域へ新聞を届ける',
  after: '地域の生活インフラを支える',
};
const request = (value: unknown) => new Request('http://localhost/api/stage3/strategy-book/ai-edit', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token' }, body: JSON.stringify(value),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadAccess.mockResolvedValue({ ok: true, access: {
    userId: 'u1', role: 'manager', companyId: body.companyId, strategyId: body.strategyId,
    revision: 8, departments: [department],
  } });
  storedWorkspace = { version: 4, state: emptyWorkspaceState() };
  mockLoadWorkspace.mockImplementation(async () => ({ ok: true, workspace: storedWorkspace }));
  mockSaveWorkspace.mockImplementation(async (_admin: unknown, args: { expectedVersion: number; state: ReturnType<typeof emptyWorkspaceState> }) => {
    storedWorkspace = { version: args.expectedVersion + 1, state: args.state };
    return { ok: true, version: storedWorkspace.version };
  });
});

describe('STAGE3 ミッション変更案の作業版保存', () => {
  it('承認済み内容を作業版へ版付き保存し、正式データは書かない', async () => {
    const res = await POST(request(body));
    expect(res.status).toBe(200);
    const sent = mockSaveWorkspace.mock.calls[0][1];
    expect(sent).toMatchObject({ companyId: body.companyId, strategyId: body.strategyId, expectedVersion: 4, userId: 'u1' });
    expect(sent.state.selections).toEqual([{
      departmentKey: 'id:d1', departmentName: '宅配事業', item: 'mission',
      base: { mission: '地域へ新聞を届ける' }, proposed: { mission: '地域の生活インフラを支える' }, decision: 'applied',
    }]);
    const reloaded = await mockLoadWorkspace({}, body.strategyId);
    expect(reloaded.workspace).toEqual({ version: 5, state: sent.state });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'stage3_ai_mission_draft_saved' }));
  });

  it('一般社員、戦略版の変更、変更前値の変更は保存しない', async () => {
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'member', revision: 8, departments: [department] } });
    expect((await POST(request(body))).status).toBe(403);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 9, departments: [department] } });
    expect((await POST(request(body))).status).toBe(409);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [{ ...department, mission: '更新済み' }] } });
    expect((await POST(request(body))).status).toBe(409);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
  });

  it('作業版の保存競合を成功として返さない', async () => {
    mockSaveWorkspace.mockResolvedValue({ ok: false, status: 409, error: 'version_conflict' });
    expect((await POST(request(body))).status).toBe(409);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('全社戦略における役割も作業版だけに保存する', async () => {
    const roleBody = { ...body, item: 'strategicRole', before: '地域の情報を届ける', after: '地域物流の改善を担う' };
    const res = await POST(request(roleBody));
    expect(res.status).toBe(200);
    const sent = mockSaveWorkspace.mock.calls[0][1];
    expect(sent.state.selections).toEqual([{
      departmentKey: 'id:d1', departmentName: '宅配事業', item: 'strategicRole',
      base: { strategicRole: '地域の情報を届ける' }, proposed: { strategicRole: '地域物流の改善を担う' }, decision: 'applied',
    }]);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'stage3_ai_work_field_draft_saved' }));
    expect(department.strategicRole).toBe('地域の情報を届ける');
  });

  it('戦略書の概要・仮説も、正式データを変えず作業版へ保存する', async () => {
    const descriptionBody = {
      ...body, item: 'missionDescription', before: '地域の生活を支える配送網を整える',
      after: '地域の小口配送を支える仕組みを整える',
    };
    const res = await POST(request(descriptionBody));
    expect(res.status).toBe(200);
    const sent = mockSaveWorkspace.mock.calls[0][1];
    expect(sent.state.selections).toEqual([{
      departmentKey: 'id:d1', departmentName: '宅配事業', item: 'missionDescription',
      base: { missionDescription: '地域の生活を支える配送網を整える' },
      proposed: { missionDescription: '地域の小口配送を支える仕組みを整える' }, decision: 'applied',
    }]);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'stage3_ai_work_field_draft_saved' }));
    expect(department.missionDescription).toBe('地域の生活を支える配送網を整える');
  });

  it('戦略書の現在の位置づけも作業版だけに保存する', async () => {
    const positionBody = { ...body, item: 'currentPosition', before: '地域の配送網を構築中', after: '地域の小口配送を担う段階' };
    const res = await POST(request(positionBody));
    expect(res.status).toBe(200);
    const sent = mockSaveWorkspace.mock.calls[0][1];
    expect(sent.state.selections).toEqual([{
      departmentKey: 'id:d1', departmentName: '宅配事業', item: 'currentPosition',
      base: { currentPosition: '地域の配送網を構築中' }, proposed: { currentPosition: '地域の小口配送を担う段階' }, decision: 'applied',
    }]);
    expect(department.currentPosition).toBe('地域の配送網を構築中');
  });

  it('重点課題を既存リストを保持したまま1件追加する', async () => {
    const issueBody = { ...body, item: 'keyIssues', before: ['顧客の小口需要に応える'], after: '配送時間を選べるサービスを提供する' };
    const res = await POST(request(issueBody));
    expect(res.status).toBe(200);
    const sent = mockSaveWorkspace.mock.calls[0][1];
    expect(sent.state.selections).toEqual([{
      departmentKey: 'id:d1', departmentName: '宅配事業', item: 'keyIssues',
      base: { keyIssues: ['顧客の小口需要に応える'] },
      proposed: { keyIssues: ['顧客の小口需要に応える', '配送時間を選べるサービスを提供する'] }, decision: 'applied',
    }]);
    expect(department.keyIssues).toEqual(['顧客の小口需要に応える']);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'stage3_ai_work_field_draft_saved' }));
  });

  it('重点課題の重複、変更前配列の競合、一般社員は保存しない', async () => {
    const issueBody = { ...body, item: 'keyIssues', before: ['顧客の小口需要に応える'], after: '配送時間を選べるサービスを提供する' };
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [{ ...department, keyIssues: ['変更済み'] }] } });
    expect((await POST(request(issueBody))).status).toBe(409);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [department] } });
    expect((await POST(request({ ...issueBody, after: '顧客の小口需要に応える' }))).status).toBe(400);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'member', revision: 8, departments: [department] } });
    expect((await POST(request(issueBody))).status).toBe(403);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
  });

  it('役割変更も権限・戦略版・変更前の値を再確認する', async () => {
    const roleBody = { ...body, item: 'strategicRole', before: '地域の情報を届ける', after: '地域物流の改善を担う' };
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'member', revision: 8, departments: [department] } });
    expect((await POST(request(roleBody))).status).toBe(403);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 9, departments: [department] } });
    expect((await POST(request(roleBody))).status).toBe(409);
    mockLoadAccess.mockResolvedValueOnce({ ok: true, access: { userId: 'u1', role: 'manager', revision: 8, departments: [{ ...department, strategicRole: '更新済み' }] } });
    expect((await POST(request(roleBody))).status).toBe(409);
    expect(mockSaveWorkspace).not.toHaveBeenCalled();
  });
});
