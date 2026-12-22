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
const snapshot = { revision: 'a'.repeat(64), asOfMonth: '2026-12', registeredIssues: [] } as unknown as Snapshot;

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
    setFinalStoryFinal: jest.fn(), setMidtermStrategy: jest.fn(),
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

test('STAGE2の既存APIで下書きと最終案を作成し、未確定の入力として保存する', async () => {
  const { state, run, request, save } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters });
  await runStage2WorkingDraft(run, snapshot);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/autopilot', '/api/generate-ot', '/api/stage2/analyze-issues', '/api/stage2/generate-draft', '/api/stage2/generate-final',
  ]);
  expect(state.applyGeneratedStoryDraft).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryEdited).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryFinal).not.toHaveBeenCalled();
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-final-draft');
});

test('STAGE3では施策を未採用候補として通常の事業・部門戦略書へ保存する', async () => {
  const { state, run, request } = setup();
  const dept = { id: 'dept-1', name: '既存事業', mission: '', projects: [], finalized: false };
  Object.assign(state, { finalStoryDraft: chapters, departments: [dept] });
  let workspace = emptyWorkspaceState();
  let version = 0;
  request.mockImplementation(async (path, options) => {
    if (path === '/api/generate-cascade') {
      expect(options?.body).toMatchObject({ finalStory: chapters });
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
  expect(workspace.status).toBe('draft');
  expect(workspace.confirmed).toBeNull();
  expect(workspace.projectSelections[0].decision).toBe('pending');
  expect(draft?.newProjects[0].project.okrs).toEqual([{ objective: '原価を把握', keyResults: ['採算を把握する'] }]);
  expect(dept.projects).toEqual([]);
});
