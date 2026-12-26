import { generatedDocument } from '@/lib/stage2/finalDocument';
import { resolvePortfolioForStrategy } from '@/lib/stage1/businessPortfolio';
import { z } from 'zod';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { externalAnalysisFingerprintOf, issueAnalysisFingerprintOf, separateIssueIds } from '@/lib/stage2/issueAnalysis';
import { hasSubstantiveChapterOne, isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import { buildStage2FinancePayload } from '@/utils/finance/stage2FinancePayload';
import { runDocumentChecks } from '@/lib/stage2/documentChecks';
import type { StrategyState } from '@/store/strategyStore';
import type { WinPatternCandidate } from '@/types/strategy';
import type { Snapshot } from './schema';
import { midtermDraftSchema, stage2InputProposalSchema } from './schema';

export type StageRequest = (path: string, options?: { method?: 'GET' | 'POST' | 'PUT'; body?: object }) => Promise<unknown>;
export type WorkingRun = {
  current: () => StrategyState;
  save: (reason: string) => Promise<void>;
  request: StageRequest;
  detail?: (message: string) => void;
};

const profileKeys = ['ceoIntent', 'thought', 'mission', 'vision', 'value'] as const;
const swotKeys = ['strength', 'weakness', 'opportunity', 'threat'] as const;
const inputKeys = [...profileKeys, ...swotKeys];
const text = (value: string | undefined) => value?.trim() ?? '';
const fields = <K extends typeof inputKeys[number]>(state: StrategyState, keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, state[key] ?? ''])) as Record<K, string>;

export function applyStage2InputProposal(state: StrategyState, proposal: z.infer<typeof stage2InputProposalSchema>) {
  const profile: Parameters<StrategyState['setMVV']>[0] = {};
  const swot: Parameters<StrategyState['setSWOT']>[0] = {};
  for (const key of profileKeys) if (!text(state[key])) profile[key] = `【AutoPilot仮案】${proposal[key]}`;
  for (const key of swotKeys) if (!text(state[key])) swot[key] = `【検討仮説】${proposal[key]}`;

  const existing = new Map((state.answers12 ?? []).map((answer) => [answer.id, answer]));
  const next = STAGE2_QUESTIONS_12.map(({ id, question, required }, index) => {
    const previous = existing.get(id);
    if (text(previous?.answer)) return previous!;
    return { ...previous, id, question, required, answer: `【仮回答】${proposal.answers[index].answer}` };
  });
  if (Object.keys(profile).length) state.setMVV(profile);
  if (Object.keys(swot).length) state.setSWOT(swot);
  if (next.some((answer, index) => answer !== state.answers12?.[index])) state.setAnswers12(next);
}

function analysesOf(stage: StrategyState) {
  const { companyId, companyName, industry, location, customerSegment, businessContent, businessSegments, businessPortfolio } = stage;
  return externalAnalysisFingerprintOf({ companyId, companyName, industry, location, customerSegment, businessContent, businessSegments, businessPortfolio });
}

function marketAnalysisReady(state: StrategyState) {
  const ot = state.swotSuggestions;
  return Boolean(ot?.generatedAt && ot.analysisScopeFingerprint === analysesOf(state) &&
    (ot.opportunity?.length ?? 0) + (ot.threat?.length ?? 0) > 0);
}

function isSubstantiveChapterOne(story: unknown) {
  return isValidFinalStoryDraft(story) && hasSubstantiveChapterOne(story[0].body);
}

const chapterSchema = z.object({ title: z.string(), body: z.string() });
const nativeDraftSchema = z.object({
  storyDraft: z.array(chapterSchema),
  winPatternsCandidate: z.array(z.object({
    id: z.string(), name: z.string(), valueDrivers: z.array(z.string()), rationale: z.string(), tradeoffs: z.string(),
    scope: z.enum(['company', 'segment']).optional(), segmentName: z.string().optional(),
  })),
});
const nativeFinalSchema = z.object({
  finalStory: z.array(chapterSchema),
  conclusion: z.string().optional(),
  midtermStrategy: z.record(z.string(), z.unknown()).optional(),
});

const bridgeSchema = z.object({
  keyThemes: z.array(z.string()).min(1),
  departmentIssues: z.array(z.string()),
  kpiCriteria: z.array(z.string()),
  commonBehaviorChanges: z.array(z.string()),
  departmentTranslationRules: z.array(z.string()).optional(),
  strategicCore: z.record(z.string(), z.unknown()).optional(),
  generatedAt: z.string(),
});

const savedTargetsSchema = z.object({ targets: z.array(z.object({
  label: z.string(), base: z.number(), unit: z.string(), dueYear: z.number().optional(),
})) });

function savedTargetsMatch(state: StrategyState) {
  const fingerprint = state.swotSuggestions?.issueAnalysis?.inputFingerprint;
  if (!fingerprint) return false;
  try {
    const saved = savedTargetsSchema.safeParse(JSON.parse(fingerprint));
    if (!saved.success) return false;
    const targets = (items: z.infer<typeof savedTargetsSchema>['targets']) =>
      items.map(({ label, base, unit, dueYear }) => JSON.stringify([label, base, unit, dueYear])).sort();
    return JSON.stringify(targets(saved.data.targets)) === JSON.stringify(targets(state.companyTargets ?? []));
  } catch {
    return false;
  }
}

export async function runStage2WorkingDraft(run: WorkingRun, snapshot: Snapshot, inputsChanged = false) {
  const { current, save, request, detail } = run;
  const first = current();
  if (!snapshot.targets.length) throw new Error('業績目標を保存してから全社戦略案を作成してください。');
  const basis = JSON.stringify({
    external: analysesOf(first),
    targets: snapshot.targets.map(({ label, value, unit, year }) => [label, value, unit, year]),
    actuals: snapshot.actuals.map(({ year, revenueMJPY, operatingIncomeMJPY }) => [year, revenueMJPY, operatingIncomeMJPY]),
    issues: snapshot.registeredIssues.map(({ title, description }) => [title, description]),
    business: snapshot.business,
    segments: snapshot.registeredSegmentActuals?.map(({ name, summary, year, revenueMJPY, operatingIncomeMJPY, totalAssetsMJPY }) =>
      [name, summary, year, revenueMJPY, operatingIncomeMJPY, totalAssetsMJPY]),
  });
  const checkpoint = () => current().stage2FinalDocumentEdits?.autoPilot ?? {};
  const plan = (state: StrategyState) => state.stage2FinalDocumentEdits?.generation
    ? state.stage2FinalDocumentEdits.midtermStrategy : state.midtermStrategy;
  const existingHandoff = checkpoint().handoff;
  if (!first.stage2FinalDocumentEdits?.generation?.pending && existingHandoff?.basis === basis && marketAnalysisReady(first) && isSubstantiveChapterOne(first.finalStoryDraft) &&
      checkpoint().midtermBasis === basis && midtermDraftSchema.safeParse(plan(first)).success) return existingHandoff;
  function record(patch: Partial<NonNullable<NonNullable<StrategyState['stage2FinalDocumentEdits']>['autoPilot']>>) {
    const state = current();
    state.setStage2FinalDocumentEdits({ ...state.stage2FinalDocumentEdits, autoPilot: { ...checkpoint(), ...patch } });
  }

  const needInputs = inputKeys.some((key) => !text(first[key])) ||
    STAGE2_QUESTIONS_12.some(({ id }) => !text(first.answers12?.find((answer) => answer.id === id)?.answer));
  async function ask(path: string, body: object) {
    const before = current();
    if (before.dirty) throw new Error('別の編集があるため、保存後にAutoPilotを再開してください。');
    const response = await request(path, { method: 'POST', body });
    const after = current();
    if (after.dirty || after.revision !== before.revision || after.version !== before.version) {
      throw new Error('生成中に入力内容が変更されました。最新の内容を保存してから再開してください。');
    }
    return response;
  }

  async function saveHandoff(midterm: z.infer<typeof midtermDraftSchema>) {
    detail?.('部門戦略への引き渡しを準備中');
    const latest = current();
    const edits = latest.stage2FinalDocumentEdits;
    if (edits?.generation?.pending) throw new Error('中計設計が未生成です。');
    if (runDocumentChecks({
      chapters: latest.finalStoryDraft ?? [], conclusion: edits?.conclusion ?? '',
      midtermStrategy: midterm, companyTargets: latest.companyTargets ?? [],
    }).some(issue => issue.kind === 'target_mismatch')) throw new Error('戦略案が業績目標と一致しません。');
    const bridge = bridgeSchema.parse(await ask('/api/stage3/generate-strategy-bridge', {
      companyId: latest.companyId,
      finalStoryFinal: latest.finalStoryDraft,
      stage2FinalDocumentEdits: { conclusion: edits?.conclusion, midtermStrategy: midterm },
    }));
    const handoff = {
      id: crypto.randomUUID(), basis, at: new Date().toISOString(),
      bridge: bridge as NonNullable<StrategyState['stage3_strategy_bridge']>,
    };
    record({ draftBasis: basis, finalBasis: basis, midtermBasis: basis, handoff });
    await save('stage2:autopilot-handoff');
    return handoff;
  }

  // 旧版は保存済みの本文と中計から引き渡しだけを復元する。
  const savedMidterm = midtermDraftSchema.safeParse(plan(first));
  if (!inputsChanged && !first.stage2FinalDocumentEdits?.generation && !first.stage2FinalDocumentEdits?.autoPilot && !needInputs &&
      first.answers12?.some(({ answer }) => answer?.startsWith('【仮回答】')) &&
      isValidFinalStoryDraft(first.storyDraft) && isSubstantiveChapterOne(first.finalStoryDraft) &&
      marketAnalysisReady(first) && savedMidterm.success && savedTargetsMatch(first)) {
    return saveHandoff(savedMidterm.data);
  }

  if (needInputs) {
    detail?.('経営者の思い・MVV・SWOTを準備中');
    const proposal = z.object({ proposal: stage2InputProposalSchema }).parse(await ask('/api/autopilot', {
      step: 'stage2-inputs', strategyId: first.strategyId, companyId: first.companyId,
      revision: snapshot.revision, asOfMonth: snapshot.asOfMonth, publicData: snapshot.publicData,
    })).proposal;
    applyStage2InputProposal(current(), proposal);
    await save('stage2:autopilot-fill-inputs');
  }

  const start = current();
  const { companyId, strategyId, industry, businessContent, businessSegments, businessPortfolio } = start;
  const mvv = fields(start, ['thought', 'mission', 'vision', 'value']);
  const swot = fields(start, swotKeys);
  const scopeKey = analysesOf(start);
  const issueBlocks = snapshot.registeredIssues;
  const financeRows = buildStage2FinancePayload({
    requestCompanyId: companyId, storeCompanyId: companyId, financePL: start.financePL,
  });
  let ot = start.swotSuggestions;
  if (!ot || !marketAnalysisReady(start)) {
    detail?.('市場を分析中');
    const response = await ask('/api/generate-ot', {
      companyName: start.companyName, industry, location: start.location, employees: start.employees,
      businessContent, businessSegments, financeRows, ...mvv, ceoIntent: start.ceoIntent,
      strength: swot.strength, weakness: swot.weakness,
    }) as {
      opportunity?: string[]; threat?: string[]; sources?: NonNullable<StrategyState['swotSuggestions']>['sources'];
      insights?: NonNullable<StrategyState['swotSuggestions']>['insights'];
      meta?: { evidence?: NonNullable<StrategyState['swotSuggestions']>['evidence']; diagnostics?: object; webSearch?: { status?: string; searchCalls?: number } };
      customerNeedMode?: string;
    };
    const opportunity = response.opportunity ?? [];
    const threat = response.threat ?? [];
    if (!opportunity.length && !threat.length) throw new Error('市場分析で機会・脅威の候補を取得できませんでした。');
    ot = {
      ...ot, opportunity, threat, generatedAt: new Date().toISOString(),
      sources: response.sources, insights: response.insights, evidence: response.meta?.evidence,
      diagnostics: { ...response.meta?.diagnostics, issueWebStatus: response.meta?.webSearch?.status, issueSearchCalls: response.meta?.webSearch?.searchCalls },
      customerNeedMode: response.customerNeedMode === 'v2' ? 'v2' : undefined, analysisScopeFingerprint: scopeKey,
    };
    current().setSwotSuggestions(ot);
    await save('stage2:autopilot-market-analysis');
    const savedAnalysis = current();
    if (savedAnalysis.swotSuggestions?.analysisScopeFingerprint !== scopeKey || !marketAnalysisReady(savedAnalysis)) {
      throw new Error('市場分析の保存結果を確認できませんでした（機会・脅威の欠落、または会社情報の不一致）。STAGE2は確定していません。再開してください。');
    }
  }

  const issueInput = {
    strategyDataId: strategyId, companyId, externalScopeFingerprint: scopeKey, ceoIntent: start.ceoIntent ?? '',
    mvv, targets: start.companyTargets ?? [], finance: start.financePL ?? [], issueBlocks,
    business: { industry, businessContent, businessSegments }, portfolio: businessPortfolio, swot,
    otAnalysis: {
      generatedAt: ot.generatedAt, opportunity: ot.opportunity, threat: ot.threat, insights: ot.insights,
      sources: ot.sources, evidence: ot.evidence, candidatePool: ot.candidatePool, selection: ot.selection,
      analysisScopeFingerprint: ot.analysisScopeFingerprint,
    },
  };
  const fingerprint = issueAnalysisFingerprintOf(issueInput);
  if (ot.issueAnalysis?.inputFingerprint !== fingerprint) {
    detail?.('業績目標を踏まえて経営課題を整理中');
    const analysisResponse = z.object({
      issues: z.array(z.object({ id: z.string(), title: z.string() }).passthrough()).min(1).max(5), generatedAt: z.string(),
    }).parse(await ask('/api/stage2/analyze-issues', {
      ...issueInput, confirmedYenYears: start.financeUnitConfirmed?.pl ?? [],
      priorIssues: (ot.issueAnalysis?.issues ?? []).slice(0, 5),
    }));
    const issueEdits = ot.issueEdits ?? {};
    ot = {
      ...ot,
      issueAnalysis: {
        issues: separateIssueIds(analysisResponse.issues, ot.issueEditBases, issueEdits),
        generatedAt: analysisResponse.generatedAt, inputFingerprint: fingerprint,
      },
      issueEdits, issueEditBases: ot.issueEditBases ?? {},
    };
    current().setSwotSuggestions(ot);
    await save('stage2:autopilot-issue-analysis');
  }

  const { candidatePool: _pool, selection: _selection, ...swotSuggestions } = ot;
  const draftPayload = {
    strategyDataId: strategyId, companyId, issueBlocks, metricsSummary: start.valueAnalysis,
    companyTargets: start.companyTargets, ceoIntent: start.ceoIntent, mvv, swot, answers12: start.answers12,
    swotSuggestions, industry, businessSegments, segments: businessSegments?.map(({ name }) => name) ?? [],
    businessPortfolio: resolvePortfolioForStrategy(start),
  };
  const existing = current();
  if (checkpoint().draftBasis !== basis || !isValidFinalStoryDraft(existing.storyDraft)) {
    detail?.('全社戦略のたたき台を作成中');
    const draft = nativeDraftSchema.parse(await ask('/api/stage2/generate-draft', draftPayload));
    if (!isValidFinalStoryDraft(draft.storyDraft)) throw new Error('全社戦略のたたき台を確認できませんでした。');
    const state = current();
    state.applyGeneratedStoryDraft(draft.storyDraft);
    state.setWinPatternsCandidate(draft.winPatternsCandidate as WinPatternCandidate[]);
    record({ draftBasis: basis, finalBasis: undefined, midtermBasis: undefined, handoff: undefined });
    await save('stage2:autopilot-strategy-draft');
  }

  const storePlan = (id: string, conclusion?: string, midterm?: z.infer<typeof midtermDraftSchema>, retry = false) => {
    const state = current();
    const previous = state.stage2FinalDocumentEdits;
    const edits = generatedDocument({
      id, retry, previous, previousConclusion: state.stage2FinalGeneratedConclusion,
      previousChapters: state.finalStoryEdited, previousPlan: state.midtermStrategy,
      confirmed: !!state.finalStoryFinal?.length, conclusion, plan: midterm,
    });
    if (!state.finalStoryFinal?.length && midterm) state.setMidtermStrategy(midterm);
    state.setStage2FinalDocumentEdits({ ...edits, autoPilot: previous?.autoPilot });
  };
  const state = current();
  if (checkpoint().finalBasis !== basis || !isSubstantiveChapterOne(state.finalStoryDraft)) {
    detail?.('最終戦略案を作成中');
    const generateFinal = async () => nativeFinalSchema.parse(await ask('/api/stage2/generate-final', {
      autoPilot: true, ...draftPayload, storyDraft: state.storyDraft, winPatternsCandidate: state.winPatternsCandidate, csvFinanceData: financeRows,
      confirmedYenYears: state.financeUnitConfirmed?.pl,
    }));
    let final = await generateFinal();
    if (isValidFinalStoryDraft(final.finalStory) && !isSubstantiveChapterOne(final.finalStory)) {
      detail?.('最終戦略案の第1章を再生成中');
      final = await generateFinal();
    }
    if (!isValidFinalStoryDraft(final.finalStory)) throw new Error('最終戦略案の4章を確認できませんでした。');
    if (!isSubstantiveChapterOne(final.finalStory)) {
      throw new Error('最終戦略案の第1章に実質的な内容がありません。STAGE2は確定していません。内容を確認して再開してください。');
    }
    const hasNumericMismatch = final.finalStory.some((chapter) => runDocumentChecks({
      chapters: [{ title: chapter.title, body: chapter.body }], conclusion: '', companyTargets: start.companyTargets ?? [],
    }).some((issue) => issue.kind === 'target_mismatch'));
    if (hasNumericMismatch) {
      throw new Error('最終戦略案の売上・営業利益が、登録済みの業績目標と一致しません。STAGE2は確定していません。内容を確認して再開してください。');
    }
    const after = current();
    const midterm = midtermDraftSchema.safeParse(final.midtermStrategy);
    const ready = midterm.success && !!final.conclusion?.trim();
    storePlan(crypto.randomUUID(), ready ? final.conclusion : undefined, ready ? midterm.data : undefined);
    after.applyGeneratedDraft(final.finalStory);
    after.setFinalStoryEdited(final.finalStory);
    record({ finalBasis: basis, midtermBasis: ready ? basis : undefined, handoff: undefined });
    await save('stage2:autopilot-final-draft');
  }

  let midterm = midtermDraftSchema.safeParse(plan(current()));
  if (current().stage2FinalDocumentEdits?.generation?.pending || !midterm.success || checkpoint().midtermBasis !== basis) {
    detail?.('中期経営計画を作成中');
    const result = z.object({ conclusion: z.string().trim().min(1), midtermStrategy: midtermDraftSchema }).parse(await ask('/api/autopilot', {
      step: 'stage2-midterm', companyId, strategyId, expectedRevision: current().revision,
    }));
    // 補完に失敗しても本文のチェックポイントを進めず、次回は中計だけ再試行する。
    if (runDocumentChecks({
      chapters: [], ...result, companyTargets: current().companyTargets ?? [],
    }).some(issue => issue.kind === 'target_mismatch')) {
      throw new Error('結論・中計設計が業績目標と一致しません。本文は保存済みです。');
    }
    const generation = current().stage2FinalDocumentEdits?.generation;
    storePlan(generation?.id ?? crypto.randomUUID(), result.conclusion, result.midtermStrategy, !!generation?.pending);
    record({ midtermBasis: basis });
    await save('stage2:autopilot-midterm-draft');
    midterm = midtermDraftSchema.safeParse(plan(current()));
  }
  if (!midterm.success) throw new Error('中計設計を保存できませんでした。');
  return saveHandoff(midterm.data);
}
