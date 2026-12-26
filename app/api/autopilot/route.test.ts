/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { logAuditEvent } from '@/lib/server/auditLog';
import { generateMidtermDraft, generateStrategy, InvalidDraftError } from '@/lib/autopilot/generate';
import { currentMonthInJapan, makeSnapshot } from '@/lib/autopilot/snapshot';
import { collectPublicData } from '@/lib/autopilot/publicData';
import { POST } from './route';

jest.mock('@/lib/supabaseAdmin');
jest.mock('@/lib/server/rbacGuard');
jest.mock('@/lib/server/auditLog');
jest.mock('@/lib/autopilot/generate');
jest.mock('@/lib/autopilot/publicData');

const companyId = '4ac0442c-7c0a-4eb2-9403-e390c2686b95';
const strategyId = 'a5df4cd2-cac4-49e6-b02e-0bca4e0a131d';
const userId = '8adf4cd2-cac4-49e6-b02e-0bca4e0a131c';
const row = {
  id: strategyId, company_id: companyId, company_name: '株式会社ジャーナル（架空）',
  industry: '運輸・物流', business_content: '新聞配達と宅配',
  finance_pl: [{ year: 2025, revenue: 160_000_000, operatingIncome: 1_500_000 }],
  departments: [{ name: '宅配', mission: '', projects: [] }],
};

function request(body: object) {
  return new NextRequest('http://localhost/api/autopilot', { method: 'POST', body: JSON.stringify(body) });
}

const originalFlag = process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
const maybeSingle = jest.fn();
const eq = jest.fn();
const from = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  jest.mocked(getAuthUserIdFromBearer).mockResolvedValue(userId);
  jest.mocked(requireMembership).mockResolvedValue({ userId, companyId, role: 'admin', departmentId: null });
  jest.mocked(collectPublicData).mockResolvedValue(undefined);
  maybeSingle.mockResolvedValue({ data: row, error: null });
  const query = { eq, maybeSingle };
  eq.mockReturnValue(query);
  from.mockReturnValue({ select: jest.fn().mockReturnValue(query) });
  jest.mocked(getSupabaseAdmin).mockReturnValue({ from } as unknown as ReturnType<typeof getSupabaseAdmin>);
});

afterEach(() => {
  if (originalFlag === undefined) delete process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
  else process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = originalFlag;
});

test('毎回所属を確認し、選択した戦略の登録済み財務だけを読む', async () => {
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(200);
  const { snapshot } = await response.json();
  expect(snapshot.actuals).toEqual([{ year: 2025, revenueMJPY: 160, operatingIncomeMJPY: 1.5 }]);
  expect(snapshot.indicators.operatingMarginPct).toBeCloseTo(0.9375);
  expect(snapshot.departments).toEqual([expect.objectContaining({ name: '宅配', basis: 'registered' })]);
  expect(eq.mock.calls).toEqual([['id', strategyId], ['company_id', companyId]]);
  expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ companyId, actorUserId: userId }));
  expect(generateStrategy).not.toHaveBeenCalled();
});

test('所属企業の権限が得られない場合は戦略を読み込まない', async () => {
  jest.mocked(requireMembership).mockResolvedValue(null);
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(403);
  expect(from).not.toHaveBeenCalled();
});

test('元データが変わった下書きは生成前に停止する', async () => {
  const response = await POST(request({
    step: 'stage2', companyId, strategyId, asOfMonth: currentMonthInJapan(), revision: '0'.repeat(64),
  }));
  expect(response.status).toBe(409);
  expect(generateStrategy).not.toHaveBeenCalled();
});

test('有効化していない環境では認証処理も開始しない', async () => {
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'false';
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(404);
  expect(getSupabaseAdmin).not.toHaveBeenCalled();
});

test('実績がない会社でも仮の全社担当範囲を用意し、財務実績を補わない', () => {
  const result = makeSnapshot({ ...row, departments: [], finance_pl: [] }, '2026-12');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('Snapshot failed');
  expect(result.snapshot.actuals).toEqual([]);
  expect(result.snapshot.departments).toEqual([expect.objectContaining({ name: '全社', basis: 'proposed' })]);
  expect(result.snapshot.missing).toContain('損益の登録実績がありません。');
});

const emptyCompany = { ...row, company_name: 'ＮＧＫ株式会社', business_content: '', finance_pl: [], departments: [] };
const supplement = {
  companyName: emptyCompany.company_name,
  business: {
    text: '検証用の事業内容',
    source: { kind: 'WEB' as const, url: 'https://example.com/profile' },
  },
  financials: {
    source: { kind: 'EDINET' as const, docId: 'S100TEST', periodEnd: '2026-03-31' },
    actuals: [{ year: 2026, revenueMJPY: 100, operatingIncomeMJPY: 8 }],
  },
  notices: [],
};

test('会社名だけでも公開資料を取得し、論点が登録されるまではSTAGE2を開始しない', async () => {
  maybeSingle.mockResolvedValue({ data: emptyCompany, error: null });
  jest.mocked(collectPublicData).mockResolvedValue({
    evidence: supplement, stage1Inputs: { fiscalYearEnd: '3', pl: [{ year: 2026, revenue: 100_000_000 }] },
  });

  const start = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(start.status).toBe(200);
  const { snapshot } = await start.json();
  expect(snapshot.actuals).toEqual([]);
  expect(snapshot.publicData).toEqual(supplement);
  expect(snapshot.stage1Inputs).toMatchObject({ fiscalYearEnd: '3', pl: [{ year: 2026, revenue: 100_000_000 }] });
  expect(snapshot.stage1Blockers).not.toHaveLength(0);
  expect(collectPublicData).toHaveBeenCalledWith(expect.objectContaining({ companyName: 'ＮＧＫ株式会社' }), expect.anything());

  const response = await POST(request({ step: 'stage2', companyId, strategyId, revision: snapshot.revision,
    asOfMonth: snapshot.asOfMonth, publicData: snapshot.publicData }));
  expect(response.status).toBe(422);
  expect(generateStrategy).not.toHaveBeenCalled();
  expect(collectPublicData).toHaveBeenCalledTimes(1);
});

test('事業別のBSや概要が空欄でも、全社の実績から論点を選び、保存後にSTAGE2へ進める', async () => {
  maybeSingle.mockResolvedValue({ data: {
    ...row, business_segments: [{ id: 'one', name: '宅配' }],
    csv_finance_data: { segmentPL: { 宅配: [{ year: 2025 }] } },
  }, error: null });
  const check = await POST(request({ step: 'stage1', companyId, strategyId, checkOnly: true }));
  const saved = (await check.json()).snapshot;
  expect(saved.stage1Blockers).toEqual(['財務分析に基づく論点の登録']);
  expect(saved.suggestedFinancialIssue).toMatchObject({ scope: 'company', description: expect.stringContaining('営業利益1.5百万円') });
  expect(saved.missing).toContain('事業別の売上高・営業利益・総資産の一部は未開示または未取得です。');
  maybeSingle.mockResolvedValue({ data: { ...row, stage1_issues: [saved.suggestedFinancialIssue] }, error: null });
  const reread = await POST(request({ step: 'stage1', companyId, strategyId, checkOnly: true }));
  const { snapshot } = await reread.json();
  expect(snapshot.stage1Blockers).toEqual([]);
  const response = await POST(request({ step: 'stage2', companyId, strategyId, revision: snapshot.revision, asOfMonth: snapshot.asOfMonth }));
  expect(response.status).toBe(200);
  expect(generateStrategy).toHaveBeenCalledTimes(1);
});

test('公開資料も登録済み財務・論点もなければ、STAGE1で不足を返す', async () => {
  maybeSingle.mockResolvedValue({ data: emptyCompany, error: null });
  jest.mocked(collectPublicData).mockResolvedValue({
    evidence: { companyName: emptyCompany.company_name, business: null, financials: null, notices: ['EDINET APIは未設定です。'] },
  });
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(200);
  const start = (await response.json()).snapshot;
  expect(start.stage1Blockers).toEqual(['財務実績を入力するか、STAGE1で論点を登録してください。']);
  expect(start.missing).toContain('事業セグメントを確認できないため、全社単位で案を作成します。');
  expect(start.publicData.notices).toContain('EDINET APIは未設定です。');
  expect(generateStrategy).not.toHaveBeenCalled();
});

test('中計設計が出力途中で止まった場合は、工程名と理由を返す', async () => {
  maybeSingle.mockResolvedValue({ data: {
    ...row, revision: 12,
    company_targets: [{ label: '売上高', base: 200, unit: '百万円', dueYear: 2029 }],
    final_story_draft: Array.from({ length: 4 }, () => ({ title: '方針', body: '全社戦略案を保存済み' })),
  }, error: null });
  jest.mocked(generateMidtermDraft).mockRejectedValue(
    Object.assign(new InvalidDraftError('incomplete'), { reason: 'incomplete' }),
  );
  const response = await POST(request({ step: 'stage2-midterm', companyId, strategyId, expectedRevision: 12 }));
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({
    code: 'INVALID_DRAFT', step: 'stage2-midterm', reason: 'incomplete',
    error: expect.stringContaining('中計設計を作成できませんでした。AIの応答が途中で終わりました。'),
  });
});

test('中計補完ルートは登録済み最終案から生成し、必須4項目を返して完了を記録する', async () => {
  const finalStory = Array.from({ length: 4 }, (_, index) => ({ title: `第${index + 1}章`, body: `保存済みの戦略本文${index + 1}` }));
  const midtermStrategy = {
    targetVisionForMidterm: '品質と安定供給を保ち、採算を確保する。',
    priorityStrategicThemes: ['金属缶の採算回復'],
    companyWideDecisionCriteria: ['需要と追加利益を確認する'],
    deploymentPrinciplesForUnits: ['製品別採算に応じて継続や見直しを決める'],
  };
  maybeSingle.mockResolvedValue({ data: {
    ...row, revision: 12,
    company_targets: [{ label: '営業利益', base: 200, unit: '百万円', dueYear: 2029 }],
    final_story_draft: finalStory,
    answers12: [
      { id: 'q-human', answer: '人が入力した判断' },
      { id: 'q-ai', answer: '【仮回答】未確認の案' },
    ],
  }, error: null });
  jest.mocked(generateMidtermDraft).mockResolvedValue(midtermStrategy as never);
  const info = jest.spyOn(console, 'info').mockImplementation();
  try {
    const response = await POST(request({ step: 'stage2-midterm', companyId, strategyId, expectedRevision: 12 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ midtermStrategy });
    expect(generateMidtermDraft).toHaveBeenCalledWith(
      expect.objectContaining({ targets: [expect.objectContaining({ label: '営業利益', year: 2029 })] }),
      expect.objectContaining({
        finalStory,
        humanAnswers: [{ id: 'q-human', answer: '人が入力した判断' }],
        aiProposals: [{ id: 'q-ai', answer: '【仮回答】未確認の案' }],
      }),
      expect.any(AbortSignal),
    );
    expect(info).toHaveBeenCalledWith('[autopilot] stage2-midterm route completed', expect.objectContaining({
      hasTargetVision: true, priorityThemeCount: 1, decisionCriteriaCount: 1, deploymentPrincipleCount: 1,
    }));
  } finally {
    info.mockRestore();
  }
});

test('会社の管理者（admin）は、AutoPilotの段階を実行できる', async () => {
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(200);
  expect(from).toHaveBeenCalled();
});

test.each(['manager', 'member'] as const)('%s は、AutoPilotを実行できず、戦略を読み込まない', async (role) => {
  jest.mocked(requireMembership).mockResolvedValue({ userId, companyId, role, departmentId: null });
  const response = await POST(request({ step: 'stage1', companyId, strategyId }));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'この会社のAutoPilotは、会社の管理者（admin）だけが実行できます。' });
  expect(from).not.toHaveBeenCalled();
  expect(generateStrategy).not.toHaveBeenCalled();
});
