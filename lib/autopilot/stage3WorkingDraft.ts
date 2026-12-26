import { z } from 'zod';
import { adoptedAutoPilotDraftOf, confirmedDepartmentKeysOf } from '@/lib/cascade/stage3DepartmentScope';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { buildDeptProposals, pickAdoptableProject, stripOkrIdentity } from '@/lib/cascade/stage3Candidates';
import { draftDepartmentsFrom, keepRegeneratedCandidates, newProjectCandidatesFrom, projectSelectionsFrom, selectionsFrom } from '@/lib/cascade/stage3Draft';
import { MAX_DRAFTS, WorkspaceStateSchema, latestDraft, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { isSameStoryChapters, isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';
import type { WorkingRun } from './stage2WorkingDraft';

type AnyRecord = Record<string, unknown>;

const workspaceResponse = z.object({
  state: WorkspaceStateSchema,
  version: z.number().int().min(0),
  revision: z.number().int(),
  stage2Status: z.enum(['confirmed', 'not_confirmed', 'story_missing']).optional(),
  stage2PendingChanges: z.boolean().optional(),
  linkedProjects: z.array(z.object({ departmentKey: z.string(), candidateId: z.string() })).optional(),
});
const cascadeResponse = z.object({
  departments: z.array(z.object({
    name: z.string(),
    projects: z.array(z.object({ title: z.string().trim().min(1) }).passthrough()),
  }).passthrough()),
});

const unadoptedDraftOf = (state: WorkspaceState, includeApplied = false) => {
  const draft = latestDraft(state);
  if (!draft) return null;
  const eligible = new Set(state.projectSelections
    .filter(({ decision }) => decision === 'pending' || (includeApplied && decision === 'applied'))
    .map(({ candidateId }) => candidateId));
  return { ...draft, newProjects: draft.newProjects.filter(({ candidateId }) => eligible.has(candidateId)) };
};

/* AutoPilotの候補が採用済みで、正式プロジェクトに sourceCandidateId で紐づいている事業・部門。名称の類似では判定しない。 */
function autoPilotAdoptedDepartmentKeys(state: WorkspaceState, departments: unknown[]): Set<string> {
  const linked = new Map<string, string>();
  for (const dept of departments as AnyRecord[]) {
    for (const project of Array.isArray(dept.projects) ? (dept.projects as AnyRecord[]) : []) {
      if (typeof project.sourceCandidateId === 'string' && isProjectActive(project)) linked.set(project.sourceCandidateId, departmentKeyOf(dept));
    }
  }
  const applied = new Set(state.projectSelections.filter(({ decision }) => decision === 'applied').map(({ candidateId }) => candidateId));
  const keys = new Set<string>();
  for (const draft of state.drafts) {
    if (draft.source !== 'autopilot') continue;
    for (const candidate of draft.newProjects) {
      if (applied.has(candidate.candidateId) && linked.get(candidate.candidateId) === candidate.departmentKey) keys.add(candidate.departmentKey);
    }
  }
  return keys;
}

export async function runStage3WorkingDraft({ current, save, request, detail }: WorkingRun) {
  const initial = current();
  const edits = initial.stage2FinalDocumentEdits;
  if (edits?.generation && (edits.generation.pending || edits.draftChangedAt || !edits.confirmed ||
      !isValidFinalStoryDraft(initial.finalStoryFinal) || !isSameStoryChapters(initial.finalStoryDraft, initial.finalStoryFinal))) {
    throw new Error('STAGE2の本文と中計設計の確定を確認できませんでした。');
  }
  if (!initial.departments?.length) {
    const segments = initial.businessSegments?.filter((segment) => segment.name.trim()) ?? [];
    const units = segments.length ? segments : [{
      name: '全社',
      scope: initial.businessContent?.trim() || '全社の戦略を部門横断で実行する。',
    }];
    initial.setDepartments(units.map((segment) => ({
      id: crypto.randomUUID(), name: segment.name, mission: segment.scope ?? '', strategy: segment.scope ?? '',
      ...(segments.length ? { segmentName: segment.name } : {}),
      projects: [], finalized: false, source: 'stage1',
      answers2: [{ chapterIndex: 0, chapterTitle: segment.name, steps: [] }],
    })));
    await save(segments.length ? 'stage3:autopilot-initialize-segments' : 'stage3:autopilot-initialize-company-wide');
  }

  const saved = current();
  const { companyId, strategyId, revision } = saved;
  if (!companyId || !strategyId || revision === undefined || saved.dirty) throw new Error('保存済みのSTAGE2を確認できませんでした。');

  const handoff = saved.stage2FinalDocumentEdits?.autoPilot?.handoff;
  const story = handoff ? saved.finalStoryDraft : [saved.finalStoryFinal, saved.finalStoryEdited, saved.finalStoryDraft].find(isValidFinalStoryDraft);
  if (!isValidFinalStoryDraft(story)) throw new Error('STAGE2の最終戦略案を作成してから部門戦略へ進みます。');

  const query = new URLSearchParams({ companyId, strategyId });
  const workspacePath = '/api/stage3/strategy-book';
  const readWorkspace = async () => workspaceResponse.parse(await request(`${workspacePath}?${query}`));
  let before = await readWorkspace();
  if (handoff && (before.stage2Status !== 'confirmed' || before.stage2PendingChanges !== false)) {
    throw new Error('保存済みの全社戦略に未確定の内容があります。STAGE2を確定してから再開してください。');
  }
  if (revision !== before.revision) throw new Error('別の操作で戦略が更新されました。再読み込みしてからAutoPilotを再開してください。');
  const official = (saved.departments ?? []) as unknown as Record<string, unknown>[];
  const officialKeys = official.map(departmentKeyOf);
  const adoptedKeys = handoff ? autoPilotAdoptedDepartmentKeys(before.state, saved.departments ?? []) : new Set<string>();
  const suppressedTitles = new Map<string, string>();

  function ensureStrategyUnchanged() {
    const now = current();
    if (now.dirty || now.version !== saved.version || now.revision !== revision) {
      throw new Error('生成中に戦略が編集されました。最新の内容を保存してから再開してください。');
    }
  }

  for (const department of saved.departments ?? []) {
    const previous = latestDraft(before.state);
    // 手動で保存した作業版には従来の再利用経路を残す。
    if (previous && !handoff && previous.source !== 'autopilot') return unadoptedDraftOf(before.state);
    const activeDraft = previous?.source === 'autopilot' && previous.autoPilotHandoffId === handoff?.id ? previous : null;
    const completed = new Set(activeDraft?.generatedDepartmentKeys?.filter((key) => officialKeys.includes(key)));
    const dept = department as unknown as Record<string, unknown>;
    const key = departmentKeyOf(dept);
    if (completed.has(key) || adoptedKeys.has(key)) continue;
    ensureStrategyUnchanged();
    detail?.(`${department.name}の部門戦略案を作成中（保存済み ${completed.size}/${official.length}部門）`);
    const response = cascadeResponse.parse(await request('/api/generate-cascade', { method: 'POST', body: {
      autoPilotDraft: true, companyId,
      thought: saved.thought, vision: saved.vision, mission: saved.mission, value: saved.value, industry: saved.industry,
      revenue: saved.revenue, employees: saved.employees, strength: saved.strength, weakness: saved.weakness,
      opportunity: saved.opportunity, threat: saved.threat, story, finalStory: story,
      finalStoryFinal: !handoff && isValidFinalStoryDraft(saved.finalStoryFinal) ? story : undefined,
      stage3_strategy_bridge: handoff?.bridge ?? (isValidFinalStoryDraft(saved.finalStoryFinal) ? saved.stage3_strategy_bridge : undefined),
      departments: [{ name: department.name, missionDraft: department.mission, projects: [], answers: department.answers2?.[0]?.steps ?? [] }],
      csvFinanceData: saved.csvFinanceData, financeUnitConfirmed: saved.financeUnitConfirmed,
      financeSummary: saved.financeSummary, businessPortfolio: saved.businessPortfolio, businessSegments: saved.businessSegments,
      midtermStrategy: saved.midtermStrategy, stage2FinalDocumentEdits: handoff ? { conclusion: saved.stage2FinalDocumentEdits?.confirmed?.conclusion, midtermStrategy: saved.midtermStrategy } : saved.stage2FinalDocumentEdits,
    } }));
    const generated = response.departments.find((candidate) => candidate.name === department.name);
    if (!generated?.projects.length) throw new Error(`${department.name}の部門戦略案を作成できませんでした。`);
    const { id: _id, ...project } = pickAdoptableProject(generated.projects[0]);
    const candidates = { [key]: [{ ...project, okrs: stripOkrIdentity(project.okrs) }] };
    const textItems = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    const intraDeptCollab = textItems(generated.intraDeptCollab ?? generated.needsCollab);
    const interDeptCollab = textItems(generated.interDeptCollab);
    const proposals = buildDeptProposals(dept, {
      ...generated, mission: generated.missionDraft, intraDeptCollab, interDeptCollab,
      needsCollab: [...intraDeptCollab, ...interDeptCollab],
    });

    ensureStrategyUnchanged();
    const priorProjects = previous?.newProjects ?? [];
    const next = newProjectCandidatesFrom([dept], candidates, priorProjects);
    if (!next.some((entry) => entry.departmentKey === key)) suppressedTitles.set(key, String(project.title ?? ''));
    const newProjects = [
      ...(activeDraft?.newProjects.filter((entry) => entry.departmentKey !== key) ?? []),
      ...keepRegeneratedCandidates({
        previous: activeDraft ? priorProjects.filter((entry) => entry.departmentKey === key) : priorProjects,
        next,
        regenKeys: new Set(activeDraft ? [key] : officialKeys),
        decidedIds: new Set(before.state.projectSelections.filter(({ decision }) => decision !== 'pending').map(({ candidateId }) => candidateId)),
      }),
    ];
    const candidateMap: Record<string, Record<string, unknown>[]> = {};
    for (const entry of newProjects) (candidateMap[entry.departmentKey] ??= []).push(entry.project);
    const draft = {
      draftId: activeDraft?.draftId ?? `draft-${crypto.randomUUID()}`,
      kind: activeDraft?.kind ?? (previous ? 'regenerated' as const : 'initial' as const),
      source: 'autopilot' as const,
      autoPilotHandoffId: handoff?.id,
      version: activeDraft?.version ?? (previous?.version ?? 0) + 1,
      createdAt: activeDraft?.createdAt ?? new Date().toISOString(),
      departments: draftDepartmentsFrom(official, candidateMap),
      newProjects,
      generatedDepartmentKeys: [...completed, key],
    };
    const updated: WorkspaceState = {
      ...before.state,
      drafts: [...before.state.drafts.filter((entry) => entry.draftId !== draft.draftId), draft].slice(-MAX_DRAFTS),
      status: 'draft',
      analysis: null,
      candidateDecisions: {},
      adjustmentProposals: [],
      dialogue: [],
      verification: null,
      selections: [
        ...before.state.selections.filter((selection) => selection.departmentKey !== key),
        ...selectionsFrom([dept], { [key]: proposals }, before.state.selections.filter((selection) => selection.departmentKey === key)),
      ],
      projectSelections: projectSelectionsFrom(official, draft.newProjects, before.state.projectSelections),
    };
    await request(workspacePath, { method: 'PUT', body: {
      companyId, strategyId, expectedVersion: before.version, expectedStrategyRevision: revision,
      state: WorkspaceStateSchema.parse(updated),
    } });
    before = await readWorkspace();
    const persistedDraft = latestDraft(before.state);
    if (before.revision !== revision || persistedDraft?.draftId !== draft.draftId ||
        !persistedDraft.generatedDepartmentKeys?.includes(key)) {
      throw new Error('部門戦略案の保存を確認できませんでした。最新の内容で再開してください。');
    }
  }
  const result = unadoptedDraftOf(before.state, latestDraft(before.state)?.source === 'autopilot');
  const covered = new Set(result?.newProjects.map(({ departmentKey }) => departmentKey));
  const missing = official
    .filter((dept) => !covered.has(departmentKeyOf(dept)))
    .map((dept) => {
      const title = suppressedTitles.get(departmentKeyOf(dept));
      return title === undefined ? String(dept.name) : `${String(dept.name)}（候補「${title}」は既存の計画と重なるため作成されませんでした）`;
    });
  if (missing.length) {
    throw new Error(`部門戦略案が未作成の事業・部門があります：${missing.join('、')}。STAGE4には進まず、不足分を作成してから再開してください。`);
  }
  return result;
}

export async function verifyStage3Adoption(
  { current, request }: WorkingRun,
  scope: { companyId: string; strategyId: string },
  candidateIds: string[],
) {
  const workspace = workspaceResponse.parse(await request(`/api/stage3/strategy-book?${new URLSearchParams(scope)}`));
  const departments = current().departments ?? [];
  const confirmed = confirmedDepartmentKeysOf(workspace.state, departments);
  const decisions = new Map(workspace.state.projectSelections.map((selection) => [selection.candidateId, selection]));
  const linked = new Map(workspace.linkedProjects?.map(({ candidateId, departmentKey }) => [candidateId, departmentKey]));
  const unconfirmed = departments.flatMap((dept) => {
    const key = departmentKeyOf(dept as unknown as Record<string, unknown>);
    const ids = new Set(workspace.linkedProjects?.filter((item) => item.departmentKey === key).map((item) => item.candidateId));
    return adoptedAutoPilotDraftOf(workspace.state, key, ids, confirmed.has(key)) ? [] : [dept.name];
  });
  const unapplied = candidateIds.filter((id) => {
    const selection = decisions.get(id);
    return selection?.decision !== 'applied' || linked.get(id) !== selection.departmentKey;
  });
  return { unconfirmed, unapplied };
}
