import { activeStage4Projects, rebaseLegacyStage4Current } from './legacyPlanSync';
import type { Stage4Baseline, Stage4Current } from '@/types/strategy';

const baseline = (projects: Stage4Baseline['projects']): Stage4Baseline => ({ projects });

describe('rebaseLegacyStage4Current: three-way merge', () => {
  it('unchanged fields take new STAGE3 values while edited fields are preserved', () => {
    const old = baseline([{
      projectId: 'p1', title: 'Alpha', kpiTargets: { orders: 10 },
      skillRequirements: { roleSkills: ['old-role'], executionSkills: [] },
      humanInvestments: [{ title: 'old investment' } as any], valueDriverLinks: ['old-link'],
    }]);
    const current: Stage4Current = { projects: [{
      ...old.projects[0], kpiTargets: { orders: 17 },
      skillRequirements: { roleSkills: ['user-role'], executionSkills: [] },
    }] };
    const next = baseline([{
      projectId: 'p1', title: 'Renamed', kpiTargets: { orders: 12 },
      skillRequirements: { roleSkills: ['new-role'], executionSkills: [] },
      humanInvestments: [{ title: 'new investment' } as any], valueDriverLinks: ['new-link'],
    }]);

    expect(rebaseLegacyStage4Current(old, current, next).projects[0]).toMatchObject({
      title: 'Renamed',
      kpiTargets: { orders: 17 },
      skillRequirements: { roleSkills: ['user-role'], executionSkills: [] },
      humanInvestments: [{ title: 'new investment' }],
      valueDriverLinks: ['new-link'],
    });
  });

  it('merges KPI additions, changes, and deletions per key', () => {
    const old = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { keep: 1, removeByUser: 2, removeUpstream: 3 } }]);
    const current: Stage4Current = { projects: [{
      ...old.projects[0],
      kpiTargets: { keep: 10, userAdded: 40 }, // removeByUser deliberately deleted
    }] };
    const next = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { keep: 11, removeByUser: 2, addUpstream: 5 } }]);

    expect(rebaseLegacyStage4Current(old, current, next).projects[0].kpiTargets).toEqual({
      keep: 10, userAdded: 40, addUpstream: 5,
    });
  });

  it('tracks project rename and reorder by stable ID, and adds new projects from the new baseline', () => {
    const old = baseline([
      { projectId: 'p1', title: 'Alpha', kpiTargets: { x: 1 } },
      { projectId: 'p2', title: 'Beta', kpiTargets: { y: 2 } },
    ]);
    const current: Stage4Current = { projects: [
      { ...old.projects[0], kpiTargets: { x: 99 } },
      { ...old.projects[1], kpiTargets: { y: 88 } },
    ] };
    const next = baseline([
      { projectId: 'p2', title: 'Beta renamed', kpiTargets: { y: 3 } },
      { projectId: 'p1', title: 'Alpha', kpiTargets: { x: 4 } },
      { projectId: 'p3', title: 'Gamma', kpiTargets: { z: 5 } },
    ]);

    expect(rebaseLegacyStage4Current(old, current, next).projects).toEqual([
      { ...next.projects[0], kpiTargets: { y: 88 } },
      { ...next.projects[1], kpiTargets: { x: 99 } },
      next.projects[2],
    ]);
  });

  it('does not transfer edits to a same-title project with a different ID', () => {
    const old = baseline([{ projectId: 'old-id', title: 'Same title', kpiTargets: { target: 99 } }]);
    const current: Stage4Current = { projects: [{ ...old.projects[0], kpiTargets: { target: 999 } }] };
    const next = baseline([{ projectId: 'new-id', title: 'Same title', kpiTargets: { target: 10 } }]);
    const result = rebaseLegacyStage4Current(old, current, next);

    expect(result.projects[0]).toEqual(next.projects[0]);
    expect(result.projects[1]).toMatchObject({
      projectId: 'old-id', title: 'Same title', sourceProjectRemoved: true,
      kpiTargets: { target: 999 },
    });
  });

  it('does not guess among duplicate ID-less legacy titles and keeps edited rows recoverable', () => {
    const old = baseline([
      { title: 'Legacy', kpiTargets: { a: 1 } },
      { title: 'Legacy', kpiTargets: { b: 2 } },
    ]);
    const current: Stage4Current = { projects: [
      { title: 'Legacy', kpiTargets: { a: 9 } },
      { title: 'Legacy', kpiTargets: { b: 8 } },
    ] };
    const next = baseline([{ projectId: 'new-id', title: 'Legacy', kpiTargets: { fresh: 3 } }]);
    const result = rebaseLegacyStage4Current(old, current, next);

    expect(result.projects[0]).toEqual(next.projects[0]);
    expect(result.projects.slice(1)).toEqual([
      { ...current.projects[0], sourceProjectRemoved: true },
      { ...current.projects[1], sourceProjectRemoved: true },
    ]);
  });

  it('title-matches only a unique legacy row when the old baseline has no IDs', () => {
    const old = baseline([{ title: 'Legacy', kpiTargets: { x: 1 } }]);
    const current: Stage4Current = { projects: [{ title: 'Legacy', kpiTargets: { x: 5 } }] };
    const next = baseline([{ projectId: 'p1', title: 'Legacy', kpiTargets: { x: 2 } }]);
    expect(rebaseLegacyStage4Current(old, current, next).projects).toEqual([
      { projectId: 'p1', title: 'Legacy', kpiTargets: { x: 5 } },
    ]);
  });

  it('archives edited deletions with their original baseline; same-ID revival merges edits and clears the flag', () => {
    const old = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { keep: 1, deletedUpstream: 2 } }]);
    const current: Stage4Current = { projects: [{ ...old.projects[0], kpiTargets: { keep: 9, deletedUpstream: 2 } }] };
    const deleted = rebaseLegacyStage4Current(old, current, baseline([]));
    expect(deleted.projects[0]).toMatchObject({ sourceProjectRemoved: true, removedBaseline: old.projects[0] });
    expect(activeStage4Projects(deleted)).toEqual([]);

    const revived = rebaseLegacyStage4Current(baseline([]), deleted, baseline([
      { projectId: 'p1', title: 'Alpha restored', kpiTargets: { keep: 3, deletedUpstream: 2, newUpstream: 4 } },
    ]));
    expect(revived.projects).toEqual([{
      projectId: 'p1', title: 'Alpha restored', kpiTargets: { keep: 9, deletedUpstream: 2, newUpstream: 4 },
    }]);
  });

  it('drops unedited deletions, but keeps edited deletions through later rebases', () => {
    const old = baseline([
      { projectId: 'edited', title: 'Edited', kpiTargets: { x: 1 } },
      { projectId: 'clean', title: 'Clean', kpiTargets: { y: 2 } },
    ]);
    const current: Stage4Current = { projects: [
      { ...old.projects[0], kpiTargets: { x: 7 } }, old.projects[1],
    ] };
    const archived = rebaseLegacyStage4Current(old, current, baseline([]));
    expect(archived.projects).toHaveLength(1);
    expect(archived.projects[0].sourceProjectRemoved).toBe(true);
    const next = rebaseLegacyStage4Current(baseline([]), archived, baseline([{ projectId: 'other', title: 'Other' }]));
    expect(next.projects.map((project) => project.title)).toEqual(['Other', 'Edited']);
  });

  it('keeps archived projects out of downstream plan and AI context helpers', () => {
    const current: Stage4Current = { projects: [
      { projectId: 'active', title: 'Active' },
      { projectId: 'removed', title: 'Removed', sourceProjectRemoved: true, kpiTargets: { target: 1000 } },
    ] };
    expect(activeStage4Projects(current).map((project) => project.title)).toEqual(['Active']);
  });
});
