import { z } from 'zod';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { externalAnalysisFingerprintOf, issueAnalysisFingerprintOf, separateIssueIds } from '@/lib/stage2/issueAnalysis';
import { FINAL_STORY_PLACEHOLDER_BODY, isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import { buildStage2FinancePayload } from '@/utils/finance/stage2FinancePayload';
import type { StrategyState } from '@/store/strategyStore';
import type { MidtermStrategy, WinPatternCandidate } from '@/types/strategy';
import type { Snapshot } from './schema';
import { stage2InputProposalSchema } from './schema';

export type StageRequest = (path: string, options?: { method?: 'GET' | 'POST' | 'PUT'; body?: object }) => Promise<unknown>;
export type WorkingRun = {
  current: () => StrategyState;
  save: (reason: string) => Promise<void>;
  request: StageRequest;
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
  midtermStrategy: z.record(z.string(), z.unknown()).optional(),
});

export async function runStage2WorkingDraft(run: WorkingRun, snapshot: Snapshot) {
  const { current, save, request } = run;
  const first = current();
  const hasEditing = first.finalStoryEdited?.some(({ body }) => body.trim() && body.trim() !== FINAL_STORY_PLACEHOLDER_BODY);
  if (isValidFinalStoryDraft(first.finalStoryFinal) || isValidFinalStoryDraft(first.finalStoryEdited) ||
      isValidFinalStoryDraft(first.finalStoryDraft)) return;
  if (hasEditing) {
    throw new Error('STAGE2に編集中の最終戦略があります。内容を確認してから再開してください。');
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

  if (needInputs) {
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
  const issueBlocks = start.stage1Issues ?? snapshot.registeredIssues;
  const financeRows = buildStage2FinancePayload({
    requestCompanyId: companyId, storeCompanyId: companyId, financePL: start.financePL,
  });
  let ot = start.swotSuggestions;
  if (!ot?.generatedAt || ot.analysisScopeFingerprint !== scopeKey) {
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
    swotSuggestions, industry, businessSegments, segments: businessSegments?.map(({ name }) => name) ?? [], businessPortfolio,
  };
  const existing = current();
  if (!isValidFinalStoryDraft(existing.storyDraft)) {
    const draft = nativeDraftSchema.parse(await ask('/api/stage2/generate-draft', draftPayload));
    if (!isValidFinalStoryDraft(draft.storyDraft)) throw new Error('全社戦略のたたき台を確認できませんでした。');
    const state = current();
    state.applyGeneratedStoryDraft(draft.storyDraft);
    if (!state.winPatternsCandidate?.length) state.setWinPatternsCandidate(draft.winPatternsCandidate as WinPatternCandidate[]);
    await save('stage2:autopilot-strategy-draft');
  }

  const state = current();
  const final = nativeFinalSchema.parse(await ask('/api/stage2/generate-final', {
    ...draftPayload, storyDraft: state.storyDraft, winPatternsCandidate: state.winPatternsCandidate, csvFinanceData: financeRows,
  }));
  if (!isValidFinalStoryDraft(final.finalStory)) throw new Error('最終戦略案の4章を確認できませんでした。');
  const after = current();
  after.applyGeneratedDraft(final.finalStory);
  after.setFinalStoryEdited(final.finalStory);
  if (!after.midtermStrategy && final.midtermStrategy) after.setMidtermStrategy(final.midtermStrategy as MidtermStrategy);
  await save('stage2:autopilot-final-draft');
}
