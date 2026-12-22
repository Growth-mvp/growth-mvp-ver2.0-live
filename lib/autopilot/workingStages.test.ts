import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { emptyWorkspaceState, verifyWorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { applyStage2InputProposal, runStage2WorkingDraft, type WorkingRun } from './stage2WorkingDraft';
import { runStage3WorkingDraft } from './stage3WorkingDraft';
import type { Snapshot } from './schema';
import type { StrategyState } from '@/store/strategyStore';

const chapters = Array.from({ length: 4 }, () => ({ title: '戦略', body: '実績と事業構成を踏まえた戦略案' }));
const proposal = {
  ceoIntent: '競争力を磨く', thought: '得意分野を伸ばす', mission: '顧客の課題を解く', vision: '継続的な成長',
  value: '品質重視', strength: '既存顧客', weakness: '採算性', opportunity: '新しい顧客層', threat: '購買変化',
  answers: STAGE2_QUESTIONS_12.map(({ id }) => ({ id, answer: '公開情報からの回答案' })),
};
const snapshot = { revision: 'a'.repeat(64), asOfMonth: '2026-12', registeredIssues: [], actuals: [], targets: [{ label: '売上高', value: 720_000, unit: '百万円', year: 2029 }] } as unknown as Snapshot;

const bridge = { keyThemes: ['採算改善'], departmentIssues: [], kpiCriteria: [], commonBehaviorChanges: [], generatedAt: '2026-12-22' };
const nativeMidterm = {
  targetVisionForMidterm: '継続的に成長する事業構造',
  priorityStrategicThemes: ['採算の改善'],
  companyWideDecisionCriteria: ['配分効果による判断'],
  deploymentPrinciplesForUnits: ['事業別の採算を計測'],
};

function setup() {
  const state = {
    companyId: 'company', strategyId: 'strategy', revision: 3, dirty: false, version: 2,
    ceoIntent: '経営者本人の意向', answers12: [{ id: STAGE2_QUESTIONS_12[0].id, answer: '入力済み回答' }],
    winPatternsCandidate: [],
    setMVV: jest.fn((patch): void => { Object.assign(state, patch); }),
    setSWOT: jest.fn((patch): void => { Object.assign(state, patch); }),
    setAnswers12: jest.fn((answers12): void => { Object.assign(state, { answers12 }); }),
    setSwotSuggestions: jest.fn((swotSuggestions): void => { Object.assign(state, { swotSuggestions }); }),
    applyGeneratedStoryDraft: jest.fn((storyDraft): void => { Object.assign(state, { storyDraft }); }),
    setWinPatternsCandidate: jest.fn((winPatternsCandidate): void => { Object.assign(state, { winPatternsCandidate }); }),
    applyGeneratedDraft: jest.fn((finalStoryDraft): void => { Object.assign(state, { finalStoryDraft }); }),
    setFinalStoryEdited: jest.fn((finalStoryEdited): void => { Object.assign(state, { finalStoryEdited }); }),
    setFinalStoryFinal: jest.fn(),
    setMidtermStrategy: jest.fn((midtermStrategy): void => { Object.assign(state, { midtermStrategy }); }),
    setStage2FinalDocumentEdits: jest.fn((stage2FinalDocumentEdits): void => { Object.assign(state, { stage2FinalDocumentEdits }); }),
  };
  const save = jest.fn().mockResolvedValue(undefined);
  const request = jest.fn<ReturnType<WorkingRun['request']>, Parameters<WorkingRun['request']>>();
  const run = { current: () => state as unknown as StrategyState, save, request };
  return { state, run, save, request };
}

test('経営者の入力と既存回答を保ち、MVV・SWOTと空欄の回答を通常の入力値として補う', () => {
  const { state, run } = setup();
  applyStage2InputProposal(run.current(), proposal);
  expect(state.ceoIntent).toBe('経営者本人の意向');
  expect(state.setMVV).toHaveBeenCalledWith(expect.objectContaining({ mission: '【AutoPilot仮案】顧客の課題を解く' }));
  expect(state.setSWOT).toHaveBeenCalledWith(expect.objectContaining({ weakness: '【検討仮説】採算性' }));
  expect(state.answers12.map(({ id }) => id)).toEqual(STAGE2_QUESTIONS_12.map(({ id }) => id));
  expect(state.answers12[0].answer).toBe('入力済み回答');
  expect(state.answers12[1].answer).toBe('【仮回答】公開情報からの回答案');
});

test('STAGE2は中計が欠けた時に自動生成し、保存した最終案を承認操作なしで引き渡す', async () => {
  const { state, run, request, save } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters })
    .mockResolvedValueOnce({ midtermStrategy: {
      midtermConcept: '採算改善と成長を両立する', targetVisionForMidterm: '継続的に成長する事業構造',
      priorityStrategicThemes: ['採算の改善'], growthStrategy: '重点事業を伸ばす', profitImprovementStrategy: '原価を見直す',
      companyWideDecisionCriteria: ['配分効果による判断'], deploymentPrinciplesForUnits: ['事業別の採算を計測'],
    } })
    .mockResolvedValueOnce(bridge);
  const handoff = await runStage2WorkingDraft(run, snapshot);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/autopilot', '/api/generate-ot', '/api/stage2/analyze-issues', '/api/stage2/generate-draft', '/api/stage2/generate-final',
    '/api/autopilot', '/api/stage3/generate-strategy-bridge',
  ]);
  expect(state.applyGeneratedStoryDraft).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryEdited).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryFinal).not.toHaveBeenCalled();
  expect(request.mock.calls[5][1]?.body).toMatchObject({ step: 'stage2-midterm', expectedRevision: 3 });
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-handoff');
  expect(handoff.bridge.keyThemes).toEqual(['採算改善']);
  await expect(runStage2WorkingDraft(run, snapshot)).resolves.toEqual(handoff);
  expect(request).toHaveBeenCalledTimes(7);
});

test('中計設計の生成が一度止まっても、保存済みのSTAGE2の案から再開する', async () => {
  const { state, run, request, save } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters })
    .mockRejectedValueOnce(new Error('中計設計の応答が途中で終わりました。'));

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('中計設計の応答が途中で終わりました。');
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-final-draft');
  request.mockClear().mockResolvedValueOnce({ midtermStrategy: nativeMidterm }).mockResolvedValueOnce(bridge);

  const handoff = await runStage2WorkingDraft(run, snapshot);
  expect(handoff.bridge).toEqual(bridge);
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/autopilot', '/api/stage3/generate-strategy-bridge']);
  expect(request.mock.calls[0][1]?.body).toMatchObject({ step: 'stage2-midterm' });
  expect(state.applyGeneratedDraft).toHaveBeenCalledTimes(1);
});

test('通常の最終生成から引き渡しに必要な中計4項目が揃ったら、追生成を省く', async () => {
  const { run, request, save } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters, midtermStrategy: nativeMidterm })
    .mockResolvedValueOnce(bridge);

  await runStage2WorkingDraft(run, snapshot);
  expect(request.mock.calls.at(-1)?.[0]).toBe('/api/stage3/generate-strategy-bridge');
  expect(request.mock.calls.some(([, options]) => options?.body && 'step' in options.body && options.body.step === 'stage2-midterm')).toBe(false);
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-handoff');
});

test('STAGE3では施策を未採用候補として通常の事業・部門戦略書へ保存する', async () => {
  const { state, run, request } = setup();
  const dept = { id: 'dept-1', name: '既存事業', mission: '', projects: [], finalized: false };
  const handoffId = 'eaa27890-1956-4cd1-9d12-a6f44a9830a9';
  Object.assign(state, {
    finalStoryDraft: chapters, finalStoryFinal: chapters.map((chapter) => ({ ...chapter, body: '旧確定版' })),
    stage2FinalDocumentEdits: { autoPilot: { handoff: { id: handoffId, bridge } } },
    departments: [dept],
  });
  let workspace = emptyWorkspaceState();
  let version = 0;
  request.mockImplementation(async (path, options) => {
    if (path === '/api/generate-cascade') {
      expect(options?.body).toMatchObject({ finalStory: chapters, finalStoryFinal: undefined, stage3_strategy_bridge: bridge });
      return { departments: [{ name: dept.name, missionDraft: '採算を見直す', projects: [{ title: '原価の見直し', okrs: [{ id: 'old', objective: '原価を把握', keyResults: ['採算を把握する'] }] }] }] };
    }
    if (options?.method === 'PUT') {
      const written = options.body as { state: typeof workspace; expectedVersion: number };
      const validated = verifyWorkspaceState(written.state, [dept]);
      if (!validated.ok) throw new Error(validated.error);
      expect(written.expectedVersion).toBe(version);
      workspace = validated.state;
      version += 1;
    }
    return { state: workspace, version, revision: 3 };
  });
  const draft = await runStage3WorkingDraft(run);
  expect(draft?.newProjects).toHaveLength(1);
  expect(draft?.autoPilotHandoffId).toBe(handoffId);
  expect(workspace.status).toBe('draft');
  expect(workspace.confirmed).toBeNull();
  expect(workspace.projectSelections[0].decision).toBe('pending');
  expect(draft?.newProjects[0].project.okrs).toEqual([{ objective: '原価を把握', keyResults: ['採算を把握する'] }]);
  expect(dept.projects).toEqual([]);
});
