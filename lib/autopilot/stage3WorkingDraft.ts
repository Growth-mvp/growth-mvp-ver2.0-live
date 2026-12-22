import { z } from 'zod';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { buildDeptProposals, pickAdoptableProject, stripOkrIdentity } from '@/lib/cascade/stage3Candidates';
import { draftDepartmentsFrom, keepRegeneratedCandidates, newProjectCandidatesFrom, projectSelectionsFrom, selectionsFrom } from '@/lib/cascade/stage3Draft';
import { MAX_DRAFTS, WorkspaceStateSchema, latestDraft, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import type { WorkingRun } from './stage2WorkingDraft';

const workspaceResponse = z.object({ state: WorkspaceStateSchema, version: z.number().int().min(0), revision: z.number().int() });
const cascadeResponse = z.object({
  departments: z.array(z.object({
    name: z.string(),
    projects: z.array(z.object({ title: z.string().trim().min(1) }).passthrough()),
  }).passthrough()),
});

const unadoptedDraftOf = (state: WorkspaceState) => {
  const draft = latestDraft(state);
  if (!draft) return null;
  const pending = new Set(state.projectSelections.filter(({ decision }) => decision === 'pending').map(({ candidateId }) => candidateId));
  return { ...draft, newProjects: draft.newProjects.filter(({ candidateId }) => pending.has(candidateId)) };
};

export async function runStage3WorkingDraft({ current, save, request }: WorkingRun) {
  const initial = current();
  if (!initial.departments?.length) {
    const segments = initial.businessSegments?.filter((segment) => segment.name.trim()) ?? [];
    if (!segments.length) throw new Error('STAGE1の事業セグメントを登録すると、部門戦略案を作成できます。');
    initial.setDepartments(segments.map((segment) => ({
      id: crypto.randomUUID(), name: segment.name, mission: segment.scope ?? '', strategy: segment.scope ?? '',
      segmentName: segment.name, projects: [], finalized: false, source: 'stage1',
      answers2: [{ chapterIndex: 0, chapterTitle: segment.name, steps: [] }],
    })));
    await save('stage3:autopilot-initialize-segments');
  }

  const saved = current();
  const { companyId, strategyId, revision } = saved;
  if (!companyId || !strategyId || revision === undefined || saved.dirty) throw new Error('保存済みのSTAGE2を確認できませんでした。');

  const handoff = saved.stage2FinalDocumentEdits?.autoPilot?.handoff;
  const story = handoff ? saved.finalStoryDraft : [saved.finalStoryFinal, saved.finalStoryEdited, saved.finalStoryDraft].find(isValidFinalStoryDraft);
  if (!isValidFinalStoryDraft(story)) throw new Error('STAGE2の最終戦略案を作成してから部門戦略へ進みます。');

  const query = new URLSearchParams({ companyId, strategyId });
  const workspacePath = '/api/stage3/strategy-book';
  const before = workspaceResponse.parse(await request(`${workspacePath}?${query}`));
  if (revision !== before.revision) throw new Error('別の操作で戦略が更新されました。再読み込みしてからAutoPilotを再開してください。');
  const previous = latestDraft(before.state);
  if (previous && (!handoff || previous.autoPilotHandoffId === handoff.id)) return unadoptedDraftOf(before.state);

  const official = (saved.departments ?? []) as unknown as Record<string, unknown>[];
  const roles: Record<string, ReturnType<typeof buildDeptProposals>> = {};
  const candidates: Record<string, Record<string, unknown>[]> = {};

  for (const department of saved.departments ?? []) {
    const response = cascadeResponse.parse(await request('/api/generate-cascade', { method: 'POST', body: {
      thought: saved.thought, vision: saved.vision, mission: saved.mission, value: saved.value, industry: saved.industry,
      revenue: saved.revenue, employees: saved.employees, strength: saved.strength, weakness: saved.weakness,
      opportunity: saved.opportunity, threat: saved.threat, story, finalStory: story,
      finalStoryFinal: !handoff && isValidFinalStoryDraft(saved.finalStoryFinal) ? story : undefined,
      stage3_strategy_bridge: handoff?.bridge ?? (isValidFinalStoryDraft(saved.finalStoryFinal) ? saved.stage3_strategy_bridge : undefined),
      departments: [{ name: department.name, missionDraft: department.mission, projects: [], answers: department.answers2?.[0]?.steps ?? [] }],
      csvFinanceData: saved.csvFinanceData, financeUnitConfirmed: saved.financeUnitConfirmed,
      financeSummary: saved.financeSummary, businessPortfolio: saved.businessPortfolio, businessSegments: saved.businessSegments,
      midtermStrategy: saved.midtermStrategy, stage2FinalDocumentEdits: handoff ? { midtermStrategy: saved.midtermStrategy } : saved.stage2FinalDocumentEdits,
    } }));
    const draft = response.departments.find((candidate) => candidate.name === department.name);
    if (!draft?.projects.length) throw new Error(`${department.name}の部門戦略案を作成できませんでした。`);
    const key = departmentKeyOf(department as unknown as Record<string, unknown>);
    const { id: _id, ...project } = pickAdoptableProject(draft.projects[0]);
    candidates[key] = [{ ...project, okrs: stripOkrIdentity(project.okrs) }];
    const textItems = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    const intraDeptCollab = textItems(draft.intraDeptCollab ?? draft.needsCollab);
    const interDeptCollab = textItems(draft.interDeptCollab);
    roles[key] = buildDeptProposals(department as unknown as Record<string, unknown>, {
      ...draft, mission: draft.missionDraft, intraDeptCollab, interDeptCollab,
      needsCollab: [...intraDeptCollab, ...interDeptCollab],
    });
  }

  const now = current();
  if (now.dirty || now.version !== saved.version || now.revision !== revision) {
    throw new Error('生成中に戦略が編集されました。最新の内容を保存してから再開してください。');
  }
  const draft = {
    draftId: `draft-${crypto.randomUUID()}`,
    kind: previous ? 'regenerated' as const : 'initial' as const,
    source: 'autopilot' as const,
    autoPilotHandoffId: handoff?.id,
    version: (previous?.version ?? 0) + 1,
    createdAt: new Date().toISOString(),
    departments: draftDepartmentsFrom(official, candidates),
    newProjects: keepRegeneratedCandidates({
      previous: previous?.newProjects ?? [],
      next: newProjectCandidatesFrom(official, candidates, previous?.newProjects),
      regenKeys: new Set(Object.keys(candidates)),
      decidedIds: new Set(before.state.projectSelections.filter(({ decision }) => decision !== 'pending').map(({ candidateId }) => candidateId)),
    }),
    generatedDepartmentKeys: Object.keys(candidates),
  };
  const updated: WorkspaceState = {
    ...before.state,
    drafts: [...before.state.drafts, draft].slice(-MAX_DRAFTS),
    status: 'draft',
    analysis: null,
    verification: null,
    selections: selectionsFrom(official, roles, before.state.selections),
    projectSelections: projectSelectionsFrom(official, draft.newProjects, before.state.projectSelections),
  };
  await request(workspacePath, { method: 'PUT', body: {
    companyId, strategyId, expectedVersion: before.version, expectedStrategyRevision: revision,
    state: WorkspaceStateSchema.parse(updated),
  } });
  const persisted = workspaceResponse.parse(await request(`${workspacePath}?${query}`));
  const persistedDraft = latestDraft(persisted.state);
  if (persistedDraft?.draftId !== draft.draftId) throw new Error('部門戦略案の保存を確認できませんでした。');
  return unadoptedDraftOf(persisted.state);
}
