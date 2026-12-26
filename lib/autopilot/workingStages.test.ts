import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { emptyWorkspaceState, verifyWorkspaceState, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { buildSavePayload } from '@/store/strategyStore';
import { buildDbRowFromState, buildStateFromDbRow } from '@/utils/supabase/strategy';
import { normalizeStrategyData } from '@/utils/supabase/normalize';
import { externalAnalysisFingerprintOf } from '@/lib/stage2/issueAnalysis';
import { applyStage2InputProposal, runStage2WorkingDraft, type WorkingRun } from './stage2WorkingDraft';
import { runStage3WorkingDraft, verifyStage3Adoption } from './stage3WorkingDraft';
import type { Snapshot } from './schema';
import type { StrategyState } from '@/store/strategyStore';

const chapterBody = '実績と事業構成を踏まえ、採算の高い既存事業を土台に顧客の課題へ応える成長シナリオを描く。重点領域へ資源を集中し、原価改善と新しい提供価値の両面で利益率を高める。その際は事業別の採算を毎期計測し、配分の効果を経営会議で確認する。';
const chapters = Array.from({ length: 4 }, () => ({ title: '戦略', body: chapterBody }));
const labelOnlyChapters = [{ title: '第1章', body: '業種=…\nM=' }, ...chapters.slice(1)];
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
  const databaseSnapshots = new Map<string, ReturnType<typeof buildDbRowFromState>>();
  save.mockImplementation(async (reason: string) => {
    databaseSnapshots.set(reason, buildDbRowFromState(buildSavePayload(run.current())));
  });
  const prioritizedIssue = {
    id: 'issue-1', title: '採算の改善', priority: 1,
    evidence: '金属缶の損失を登録実績で確認', unknowns: '追加投資は利益と需要の確認後に判断',
  };
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [prioritizedIssue], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters })
    .mockResolvedValueOnce({ conclusion: '今回の選択', midtermStrategy: {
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
  expect(request.mock.calls[4][1]?.body).toMatchObject({
    autoPilot: true, storyDraft: chapters,
    swotSuggestions: { issueAnalysis: { issues: [prioritizedIssue] } },
    answers12: expect.arrayContaining([
      expect.objectContaining({ answer: '入力済み回答' }),
      expect.objectContaining({ answer: '【仮回答】公開情報からの回答案' }),
    ]),
  });
  expect(state.applyGeneratedStoryDraft).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryEdited).toHaveBeenCalledWith(chapters);
  expect(state.setFinalStoryFinal).not.toHaveBeenCalled();
  expect(request.mock.calls[5][1]?.body).toMatchObject({ step: 'stage2-midterm', expectedRevision: 3 });
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-handoff');
  expect(databaseSnapshots.get('stage2:autopilot-midterm-draft')?.swot_suggestions).toMatchObject({ midtermStrategy: expect.objectContaining(nativeMidterm) });
  expect(databaseSnapshots.get('stage2:autopilot-handoff')?.stage2_final_document_edits).toMatchObject({
    autoPilot: { handoff: expect.objectContaining({ bridge }) },
  });
  expect(handoff.bridge.keyThemes).toEqual(['採算改善']);
  await expect(runStage2WorkingDraft(run, snapshot)).resolves.toEqual(handoff);
  expect(request).toHaveBeenCalledTimes(7);

  const row = databaseSnapshots.get('stage2:autopilot-handoff');
  expect(row?.stage2_final_document_edits).toMatchObject({ autoPilot: { handoff } });
  expect(row?.swot_suggestions).toMatchObject({ midtermStrategy: expect.objectContaining(nativeMidterm) });
  const fresh = setup();
  Object.assign(fresh.state, normalizeStrategyData(buildStateFromDbRow(JSON.parse(JSON.stringify(row)))), { companyId: 'company' });
  await expect(runStage2WorkingDraft(fresh.run, snapshot)).resolves.toEqual(handoff);
  expect(fresh.request).not.toHaveBeenCalled();
});

test('中計設計の生成が一度止まっても、保存済みのSTAGE2の案から再開する', async () => {
  const { state, run, request, save } = setup();
  Object.assign(state, { companyTargets: [{ label: '売上高', base: 720000, unit: '百万円', dueYear: 2029 }] });
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters })
    .mockRejectedValueOnce(new Error('中計設計の応答が途中で終わりました。'));

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('中計設計の応答が途中で終わりました。');
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-final-draft');
  expect(run.current().stage2FinalDocumentEdits?.generation?.pending).toBe(true);
  request.mockClear().mockResolvedValueOnce({ conclusion: '全社売上目標は500億円。', midtermStrategy: nativeMidterm });
  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('業績目標と一致しません');
  expect(run.current().stage2FinalDocumentEdits?.generation?.pending).toBe(true);
  expect(state.setMidtermStrategy).not.toHaveBeenCalled();
  request.mockClear().mockResolvedValueOnce({ conclusion: '今回の選択', midtermStrategy: nativeMidterm }).mockResolvedValueOnce(bridge);

  const handoff = await runStage2WorkingDraft(run, snapshot);
  expect(handoff.bridge).toEqual(bridge);
  expect(run.current().stage2FinalDocumentEdits?.generation?.pending).toBe(false);
  expect(request.mock.calls[1][1]?.body).toMatchObject({ stage2FinalDocumentEdits: {
    conclusion: '今回の選択', midtermStrategy: nativeMidterm,
  } });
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
    .mockResolvedValueOnce({ finalStory: chapters, conclusion: '今回の選択', midtermStrategy: nativeMidterm })
    .mockResolvedValueOnce(bridge);

  await runStage2WorkingDraft(run, snapshot);
  expect(request.mock.calls.at(-1)?.[0]).toBe('/api/stage3/generate-strategy-bridge');
  expect(request.mock.calls.some(([, options]) => options?.body && 'step' in options.body && options.body.step === 'stage2-midterm')).toBe(false);
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-handoff');
});

test('旧版で保存済みのSTAGE2は、同じ目標なら戦略本文を生成し直さず引き渡しから復元する', async () => {
  const { state, run, request, save } = setup();
  applyStage2InputProposal(run.current(), proposal);
  const targets = [{ id: 'sales', label: '売上高', base: 720000, unit: '百万円', dueYear: 2029 }];
  Object.assign(state, {
    companyTargets: targets, storyDraft: chapters, finalStoryDraft: chapters, midtermStrategy: nativeMidterm,
    swotSuggestions: {
      generatedAt: '2026-12-22', opportunity: ['市場の変化'],
      analysisScopeFingerprint: externalAnalysisFingerprintOf({ companyId: 'company' }),
      issueAnalysis: { inputFingerprint: JSON.stringify({ targets }) },
    },
  });
  request.mockResolvedValueOnce(bridge);

  await expect(runStage2WorkingDraft(run, snapshot)).resolves.toMatchObject({ bridge });
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/stage3/generate-strategy-bridge']);
  expect(save).toHaveBeenCalledWith('stage2:autopilot-handoff');
  expect(state.applyGeneratedDraft).not.toHaveBeenCalled();
});

test.each([true, false])('今回の中計が未生成または未確定の場合は部門作成前に止まる（pending=%s）', async pending => {
  const { state, run, request, save } = setup();
  Object.assign(state, {
    finalStoryDraft: chapters, stage2FinalDocumentEdits: { generation: { id: 'draft', pending } },
  });
  await expect(runStage3WorkingDraft(run)).rejects.toThrow('STAGE2');
  expect(request).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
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
      expect(options?.body).toMatchObject({ autoPilotDraft: true, finalStory: chapters, finalStoryFinal: undefined, stage3_strategy_bridge: bridge });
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
    return { state: workspace, version, revision: 3, stage2Status: 'confirmed', stage2PendingChanges: false };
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

test('次の部門が停止しても、リロード後に保存済み部門を再生成せず、同じ草案に残りを保存する', async () => {
  const departments = ['第一事業', '第二事業'].map((name, index) => ({
    id: `dept-${index}`, name, mission: '', projects: [], finalized: false,
  }));
  const stage2 = {
    finalStoryDraft: chapters,
    stage2FinalDocumentEdits: { autoPilot: { handoff: { id: 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', bridge } } },
    departments,
  };
  let workspace = emptyWorkspaceState();
  let version = 0;
  const generated: string[] = [];
  let stopSecond = true;
  const handleRequest: WorkingRun['request'] = async (path, options) => {
    if (path === '/api/generate-cascade') {
      const { departments: [department] } = options?.body as { departments: typeof departments };
      generated.push(department.name);
      if (stopSecond && department.name === '第二事業') throw new Error('テーマ設計で停止');
      return { departments: [{ name: department.name, missionDraft: '部門の役割', projects: [{ title: `${department.name}の採算改善` }] }] };
    }
    if (options?.method === 'PUT') {
      const body = options.body as { state: typeof workspace; expectedVersion: number };
      expect(body.expectedVersion).toBe(version);
      const verified = verifyWorkspaceState(body.state, departments);
      if (!verified.ok) throw new Error(verified.error);
      workspace = verified.state;
      version += 1;
    }
    return JSON.parse(JSON.stringify({ state: workspace, version, revision: 3, stage2Status: 'confirmed', stage2PendingChanges: false }));
  };
  const first = setup();
  Object.assign(first.state, stage2);
  first.request.mockImplementation(handleRequest);
  await expect(runStage3WorkingDraft(first.run)).rejects.toThrow('テーマ設計で停止');
  const saved = workspace.drafts[0];
  expect(saved.generatedDepartmentKeys).toEqual([departmentKeyOf(departments[0])]);
  expect(saved.newProjects).toHaveLength(1);

  stopSecond = false;
  const fresh = setup();
  Object.assign(fresh.state, stage2);
  fresh.request.mockImplementation(handleRequest);
  const result = await runStage3WorkingDraft(fresh.run);
  expect(generated).toEqual(['第一事業', '第二事業', '第二事業']);
  expect(result?.draftId).toBe(saved.draftId);
  expect(result?.newProjects).toHaveLength(2);
  expect(workspace.drafts).toHaveLength(1);
  expect(version).toBe(2);
  await expect(runStage3WorkingDraft(fresh.run)).resolves.toEqual(result);
  expect(generated).toHaveLength(3);
});

test('市場分析の機会・脅威が空の保存済み引き渡しは再利用せず、市場分析を再実行する', async () => {
  const { state, run, request } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: chapters, conclusion: '今回の選択', midtermStrategy: nativeMidterm })
    .mockResolvedValueOnce(bridge);
  await runStage2WorkingDraft(run, snapshot);

  Object.assign(state, { swotSuggestions: { ...(state as { swotSuggestions?: object }).swotSuggestions, opportunity: [], threat: [] } });
  request.mockClear()
    .mockResolvedValueOnce({ opportunity: ['新しい市場'], threat: [] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-23' })
    .mockResolvedValueOnce(bridge);
  await runStage2WorkingDraft(run, snapshot);
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/generate-ot', '/api/stage2/analyze-issues', '/api/stage3/generate-strategy-bridge']);
});

test('市場分析を保存した後に機会・脅威が欠けていたら、STAGE2を確定せず再開できるエラーにする', async () => {
  const { state, run, request, save } = setup();
  save.mockImplementation(async (reason: string) => {
    if (reason === 'stage2:autopilot-market-analysis') {
      Object.assign(state, { swotSuggestions: { ...(state as { swotSuggestions?: object }).swotSuggestions, opportunity: [], threat: [] } });
    }
  });
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] });

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('市場分析の保存結果を確認できませんでした');
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/autopilot', '/api/generate-ot']);
  expect(state.applyGeneratedStoryDraft).not.toHaveBeenCalled();
  expect((state as { stage2FinalDocumentEdits?: { autoPilot?: { handoff?: unknown } } }).stage2FinalDocumentEdits?.autoPilot?.handoff).toBeUndefined();
});

test('最終戦略案の第1章がラベルだけなら1回再生成し、なお不足ならSTAGE2を確定しない', async () => {
  const { state, run, request, save } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: labelOnlyChapters })
    .mockResolvedValueOnce({ finalStory: labelOnlyChapters });

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('第1章に実質的な内容がありません');
  expect(request.mock.calls.filter(([path]) => path === '/api/stage2/generate-final')).toHaveLength(2);
  expect(state.applyGeneratedDraft).not.toHaveBeenCalled();
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-strategy-draft');
});

test('最終本文の作成が中断したら、保存したたたき台から再開して引き渡す', async () => {
  const { state, run, request, save } = setup();
  const incomplete = '最終戦略案の「どう戦う」を作成できませんでした。保存済みのたたき台から再開できます。';
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockRejectedValueOnce(new Error(incomplete));

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow(incomplete);
  expect(state.applyGeneratedDraft).not.toHaveBeenCalled();
  expect(save).toHaveBeenLastCalledWith('stage2:autopilot-strategy-draft');

  request.mockClear();
  request.mockResolvedValueOnce({ finalStory: chapters, conclusion: '今回の選択', midtermStrategy: nativeMidterm }).mockResolvedValueOnce(bridge);
  await expect(runStage2WorkingDraft(run, snapshot)).resolves.toMatchObject({ bridge });
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    '/api/stage2/generate-final', '/api/stage3/generate-strategy-bridge',
  ]);
});

test('最終戦略案の第1章が不足しても、再生成で内容が揃えば引き渡しまで進む', async () => {
  const { run, request } = setup();
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: labelOnlyChapters })
    .mockResolvedValueOnce({ finalStory: chapters, conclusion: '今回の選択', midtermStrategy: nativeMidterm })
    .mockResolvedValueOnce(bridge);

  await expect(runStage2WorkingDraft(run, snapshot)).resolves.toMatchObject({ bridge });
  expect(request.mock.calls.filter(([path]) => path === '/api/stage2/generate-final')).toHaveLength(2);
});

test('最終案の営業利益が登録目標と食い違うなら、STAGE2を確定も引き渡しもしない', async () => {
  const { state, run, request } = setup();
  Object.assign(state, { companyTargets: [{ label: '営業利益', base: 200, unit: '百万円', dueYear: 2029 }] });
  const wrongChapters = chapters.map((c, i) => i === 2 ? { ...c, body: '2029年度の営業利益目標は999百万円とする。' } : c);
  request
    .mockResolvedValueOnce({ proposal })
    .mockResolvedValueOnce({ opportunity: ['市場の変化'], threat: ['競合の変化'] })
    .mockResolvedValueOnce({ issues: [{ id: 'issue-1', title: '採算の改善' }], generatedAt: '2026-12-22' })
    .mockResolvedValueOnce({ storyDraft: chapters, winPatternsCandidate: [] })
    .mockResolvedValueOnce({ finalStory: wrongChapters });

  await expect(runStage2WorkingDraft(run, snapshot)).rejects.toThrow('業績目標と一致しません');
  expect(state.applyGeneratedDraft).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([path]) => path)).not.toContain('/api/stage3/generate-strategy-bridge');
});

test('採用後は戦略書を読み戻し、確定記録と採用済み候補が無い部門・施策を示す', async () => {
  const { state, run, request } = setup();
  Object.assign(state, { departments: [{ id: 'dept-1', name: '第一事業', mission: '', projects: [], finalized: false }] });
  request.mockResolvedValueOnce({ state: emptyWorkspaceState(), version: 1, revision: 3 });
  await expect(verifyStage3Adoption(run, { companyId: 'company', strategyId: 'strategy' }, ['c1']))
    .resolves.toEqual({ unconfirmed: ['第一事業'], unapplied: ['c1'] });
});

type Stage3Workspace = { value: WorkspaceState; version: number };

function stage3Harness(departments: Array<Record<string, unknown>>, handoffId: string, workspace: Stage3Workspace, generated: string[]) {
  const { state, run, request } = setup();
  Object.assign(state, {
    finalStoryDraft: chapters,
    stage2FinalDocumentEdits: { autoPilot: { handoff: { id: handoffId, bridge } } },
    departments,
  });
  const puts: unknown[] = [];
  request.mockImplementation(async (path, options) => {
    if (path === '/api/generate-cascade') {
      const { departments: [department] } = options?.body as { departments: Array<{ name: string }> };
      generated.push(department.name);
      return { departments: [{ name: department.name, missionDraft: '部門の役割', projects: [{ title: `${department.name}の採算改善 ${generated.length}` }] }] };
    }
    if (options?.method === 'PUT') {
      const body = options.body as { state: WorkspaceState; expectedVersion: number };
      puts.push(body);
      expect(body.expectedVersion).toBe(workspace.version);
      const verified = verifyWorkspaceState(body.state, departments as never);
      if (!verified.ok) throw new Error(verified.error);
      workspace.value = verified.state;
      workspace.version += 1;
    }
    return JSON.parse(JSON.stringify({ state: workspace.value, version: workspace.version, revision: 3, stage2Status: 'confirmed', stage2PendingChanges: false }));
  });
  return { run, puts };
}

function latestCandidateIdOf(workspace: Stage3Workspace, key: string): string {
  const latest = [...workspace.value.drafts].sort((a, b) => a.version - b.version).at(-1);
  const candidate = latest?.newProjects.find((entry) => entry.departmentKey === key);
  if (!candidate) throw new Error(`候補がありません: ${key}`);
  return candidate.candidateId;
}

function adoptWithLink(workspace: Stage3Workspace, departments: Array<Record<string, unknown>>, dept: Record<string, unknown>, candidateId: string, linked: boolean) {
  workspace.value = {
    ...workspace.value,
    projectSelections: workspace.value.projectSelections.map((selection) =>
      selection.candidateId === candidateId ? { ...selection, decision: 'applied' as const } : selection),
  };
  if (linked) {
    (departments.find((entry) => entry === dept) as { projects: unknown[] }).projects = [
      { id: `p-${candidateId}`, sourceCandidateId: candidateId, title: '採用済みの計画' },
    ];
  }
}

test('採用済みのAutoPilot事業部は、新しいhandoffでも再生成せず、全件採用済みなら生成も保存もやり直さない', async () => {
  const workspace: Stage3Workspace = { value: emptyWorkspaceState(), version: 0 };
  const generated: string[] = [];
  const departments = [
    { id: 'dept-a', name: '第一事業', mission: '', projects: [], finalized: false },
    { id: 'dept-b', name: '第二事業', mission: '', projects: [], finalized: false },
  ];
  await runStage3WorkingDraft(stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated).run);
  expect(generated).toHaveLength(2);
  for (const dept of departments) {
    const key = departmentKeyOf(dept);
    adoptWithLink(workspace, departments, dept, latestCandidateIdOf(workspace, key), true);
  }
  const second = stage3Harness(departments, '0b1c2d3e-4f50-4a61-8b72-9c0d1e2f3a4b', workspace, generated);
  const result = await runStage3WorkingDraft(second.run);
  expect(generated).toHaveLength(2);
  expect(second.puts).toHaveLength(0);
  expect(result?.newProjects.map(({ candidateId }) => candidateId).sort()).toEqual(
    departments.map((dept) => latestCandidateIdOf(workspace, departmentKeyOf(dept))).sort(),
  );
});

test('一部の事業部だけ採用済みなら、新しいhandoffでは未採用の事業部だけを作り、採用済みの候補を重複させない', async () => {
  const workspace: Stage3Workspace = { value: emptyWorkspaceState(), version: 0 };
  const generated: string[] = [];
  const departments = [
    { id: 'dept-a', name: '第一事業', mission: '', projects: [], finalized: false },
    { id: 'dept-b', name: '第二事業', mission: '', projects: [], finalized: false },
  ];
  const keyA = departmentKeyOf(departments[0]);
  const keyB = departmentKeyOf(departments[1]);
  await runStage3WorkingDraft(stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated).run);
  const adoptedA = latestCandidateIdOf(workspace, keyA);
  const pendingB = latestCandidateIdOf(workspace, keyB);
  adoptWithLink(workspace, departments, departments[0], adoptedA, true);

  const result = await runStage3WorkingDraft(stage3Harness(departments, '0b1c2d3e-4f50-4a61-8b72-9c0d1e2f3a4b', workspace, generated).run);
  expect(generated.slice(2)).toEqual(['第二事業']);
  const candidatesOf = (key: string) => result?.newProjects.filter((entry) => entry.departmentKey === key).map(({ candidateId }) => candidateId) ?? [];
  expect(candidatesOf(keyA)).toEqual([adoptedA]);
  expect(candidatesOf(keyB)).toHaveLength(1);
  expect(candidatesOf(keyB)[0]).not.toBe(pendingB);
});

test('同じ名称の正式プロジェクトがあっても、候補との紐づきが無ければ採用済みとみなさず、事業部を作り直す', async () => {
  const workspace: Stage3Workspace = { value: emptyWorkspaceState(), version: 0 };
  const generated: string[] = [];
  const departments = [
    { id: 'dept-a', name: '第一事業', mission: '', projects: [], finalized: false },
    { id: 'dept-b', name: '第二事業', mission: '', projects: [], finalized: false },
  ];
  await runStage3WorkingDraft(stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated).run);
  adoptWithLink(workspace, departments, departments[0], latestCandidateIdOf(workspace, departmentKeyOf(departments[0])), false);
  (departments[0] as { projects: unknown[] }).projects = [{ id: 'manual-1', title: '第一事業の採算改善 1' }];

  await runStage3WorkingDraft(stage3Harness(departments, '0b1c2d3e-4f50-4a61-8b72-9c0d1e2f3a4b', workspace, generated).run);
  expect(generated.slice(2)).toEqual(expect.arrayContaining(['第一事業', '第二事業']));
});

test('同じAutoPilot実行を再開したら、採用済みの候補を含めて新しい候補も正式プロジェクトも作らない', async () => {
  const workspace: Stage3Workspace = { value: emptyWorkspaceState(), version: 0 };
  const generated: string[] = [];
  const departments = [
    { id: 'dept-a', name: '第一事業', mission: '', projects: [], finalized: false },
    { id: 'dept-b', name: '第二事業', mission: '', projects: [], finalized: false },
  ];
  await runStage3WorkingDraft(stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated).run);
  const candidateIds = departments.map((dept) => latestCandidateIdOf(workspace, departmentKeyOf(dept)));
  for (const dept of departments) adoptWithLink(workspace, departments, dept, latestCandidateIdOf(workspace, departmentKeyOf(dept)), true);

  const resumed = stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated);
  const result = await runStage3WorkingDraft(resumed.run);
  expect(generated).toHaveLength(2);
  expect(resumed.puts).toHaveLength(0);
  expect(result?.newProjects.map(({ candidateId }) => candidateId).sort()).toEqual([...candidateIds].sort());
});

test('同名の通常プロジェクトがある事業部は、AutoPilotの候補を黙って落とさず、事業部名を示して停止する', async () => {
  const workspace: Stage3Workspace = { value: emptyWorkspaceState(), version: 0 };
  const generated: string[] = [];
  const departments = [
    { id: 'dept-a', name: '第一事業', mission: '', projects: [], finalized: false },
    { id: 'dept-b', name: '第二事業', mission: '', projects: [{ id: 'manual-b', title: '第二事業の採算改善 2' }], finalized: false },
  ];
  await expect(runStage3WorkingDraft(stage3Harness(departments, 'eaa27890-1956-4cd1-9d12-a6f44a9830a9', workspace, generated).run))
    .rejects.toThrow('未作成の事業・部門があります：第二事業（候補「第二事業の採算改善 2」は既存の計画と重なるため作成されませんでした）');
  expect(departments[1].projects).toEqual([{ id: 'manual-b', title: '第二事業の採算改善 2' }]);
});
