import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { runDraft } from './run';
import { projectId, type Checkpoint, type DepartmentDraft, type ExecutionDraft, type Snapshot, type StrategyDraft } from './schema';

type StepRequest = Parameters<typeof runDraft>[0]['request'];

const scope = {
  companyId: '4ac0442c-7c0a-4eb2-9403-e390c2686b95',
  strategyId: 'a5df4cd2-cac4-49e6-b02e-0bca4e0a131d',
};

const snapshot: Snapshot = {
  companyName: '株式会社ジャーナル（架空）', revision: 'f'.repeat(64), asOfMonth: '2026-12',
  industry: '運輸・物流', business: '新聞配達・宅配', customerSegment: '',
  segments: ['新聞配達', '宅配'], principles: { mission: '', vision: '', values: '', ceoIntent: '' },
  targets: [], registeredIssues: [], missing: [],
  departments: [
    { id: 'department-1', name: '新聞配達', basis: 'registered', mission: '', existingProjects: [] },
    { id: 'department-2', name: '宅配', basis: 'registered', mission: '', existingProjects: [] },
  ],
  actuals: [{ year: 2025, revenueMJPY: 160, operatingIncomeMJPY: 1.5 }],
  indicators: { operatingMarginPct: 0.9375, revenueCagrPct: null, roicPct: null },
};

const strategy: StrategyDraft = {
  strategy: '宅配の受注前に配達単価と配達原価を確認する。',
  priorities: [{ title: '配達採算', reason: '拡大時の赤字を防ぐ', evidence: '登録営業利益率は約0.9%', uncertainty: '宅配単体の原価は未確認' }],
  swot: { strengths: '地域の配達網', weaknesses: '営業利益率', opportunities: '地域配送の需要仮説', threats: '配送密度低下の仮説' },
  answers: STAGE2_QUESTIONS_12.map(({ id }) => ({ id, answer: '新規案件の配達採算を検証する案。' })),
};

const departments: DepartmentDraft = {
  departments: snapshot.departments.map(({ id, name }) => ({
    departmentId: id, role: '現場の配達情報を共有する',
    answers: Array.from({ length: 6 }, () => '地域別の配送実績を確認する案。'),
    project: { title: `${name}の配達工数を計測`, priorityIndex: 0, rationale: '配達原価把握のため', kpi: `${name}の1件当たり配達時間` },
  })),
  coordination: [{ departmentIds: ['department-1', 'department-2'], decision: '同じ地区の計測方法を共通化する。' }],
};

function planFor(kpi: string): ExecutionDraft {
  const unknown = { amountMJPY: null, basis: '見積未取得', period: '' };
  return {
    objective: '配達工数を把握する',
    kpi: { label: kpi, target: null, unit: '分', due: '2027-03', basis: '現状値の測定後に目標値を検討' },
    actions: [{ title: '計測ルートを決める', due: '2027-01' }, { title: '配達工数を測る', due: '2027-02' }],
    finance: { revenueIncrease: unknown, costSavings: unknown, capex: unknown, opex: unknown },
    confirmationItems: ['計測対象の担当者とルート'],
  };
}

function mockRequest(failOn?: string) {
  return jest.fn<ReturnType<StepRequest>, Parameters<StepRequest>>().mockImplementation(async (input) => {
    switch (input.step) {
      case 'stage1': return { snapshot };
      case 'stage2': return { strategy };
      case 'stage3': return { departments };
      case 'stage4': {
        if (input.departmentId === failOn) throw new Error('中断');
        const department = departments.departments.find(({ departmentId }) => departmentId === input.departmentId)!;
        return { projectId: projectId(input.departmentId), plan: planFor(department.project.kpi) };
      }
    }
  });
}

test('登録済みの情報からSTAGE1〜4を一回の実行でつなぐ', async () => {
  const request = mockRequest();
  const result = await runDraft({ scope, request, checkpoint: jest.fn(), progress: jest.fn() });
  expect(request.mock.calls.map(([call]) => call.step)).toEqual(['stage1', 'stage2', 'stage3', 'stage4', 'stage4']);
  expect(result.plans.map(({ projectId: id }) => id)).toEqual(['ap:department-1:1', 'ap:department-2:1']);
  expect(result.plans[0].plan.kpi.label).toBe(departments.departments[0].project.kpi);
  expect(result.plans[0].plan.finance.capex.amountMJPY).toBeNull();
});

test('途中まで生成できた実行計画を維持し、未完了の施策だけを再開する', async () => {
  let saved: Checkpoint | undefined;
  await expect(runDraft({
    scope, request: mockRequest('department-2'), checkpoint: (updated) => { saved = updated; }, progress: jest.fn(),
  })).rejects.toThrow('中断');
  expect(saved?.plans).toHaveLength(1);
  const request = mockRequest();
  const result = await runDraft({ scope, initial: saved, request, checkpoint: jest.fn(), progress: jest.fn() });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ step: 'stage4', departmentId: 'department-2' }));
  expect(result.plans).toHaveLength(2);
});

test('前のSTAGEと一致しないKPIを実行計画として保存しない', async () => {
  const checkpoint = jest.fn();
  const request = jest.fn<ReturnType<StepRequest>, Parameters<StepRequest>>()
    .mockResolvedValue({ projectId: 'ap:department-1:1', plan: planFor('別の施策のKPI') });
  await expect(runDraft({
    scope, initial: { snapshot, strategy, departments, plans: [] }, request, checkpoint, progress: jest.fn(),
  })).rejects.toThrow();
  expect(checkpoint).not.toHaveBeenCalled();
});

test('別の部門IDを返すSTAGE3の結果を次に渡さない', async () => {
  const request = jest.fn<ReturnType<StepRequest>, Parameters<StepRequest>>().mockResolvedValue({
    departments: { ...departments, departments: departments.departments.map((d) => ({ ...d, departmentId: 'unknown' })) },
  });
  const checkpoint = jest.fn();
  await expect(runDraft({
    scope, initial: { snapshot, strategy, plans: [] }, request, checkpoint, progress: jest.fn(),
  })).rejects.toThrow();
  expect(checkpoint).not.toHaveBeenCalled();
});

test('STAGE1を保存して再確認した後も未入力なら、STAGE2以降を呼ばない', async () => {
  const incomplete = { ...snapshot, stage1Blockers: ['宅配の事業別BS（総資産）'] };
  const request = jest.fn<ReturnType<StepRequest>, Parameters<StepRequest>>().mockResolvedValue({ snapshot: incomplete });
  const prepareStage1 = jest.fn().mockResolvedValue(incomplete);
  await expect(runDraft({ scope, request, prepareStage1, checkpoint: jest.fn(), progress: jest.fn() }))
    .rejects.toThrow('STAGE2〜4の生成を待っています');
  expect(prepareStage1).toHaveBeenCalled();
  expect(request.mock.calls.map(([body]) => body.step)).toEqual(['stage1']);
});

test('STAGE1保存後に取得したrevisionでSTAGE2を始める', async () => {
  const request = mockRequest();
  const saved = { ...snapshot, revision: 'e'.repeat(64), stage1Blockers: [] };
  await runDraft({ scope, request, checkpoint: jest.fn(), progress: jest.fn(), prepareStage1: async () => saved });
  expect(request.mock.calls.find(([body]) => body.step === 'stage2')?.[0]).toMatchObject({ revision: saved.revision });
});
