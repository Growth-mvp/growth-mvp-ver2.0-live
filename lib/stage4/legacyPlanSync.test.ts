import { rebaseLegacyStage4Current } from './legacyPlanSync';
import type { Stage4Baseline, Stage4Current } from '@/types/strategy';

const baseline = (projects: Stage4Baseline['projects']): Stage4Baseline => ({ projects });

describe('rebaseLegacyStage4Current', () => {
  it('STAGE3のKPI更新時に既存の手入力を保持し、baselineだけを更新する', () => {
    const old = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { orders: 10 } }]);
    const current: Stage4Current = { projects: [{ ...old.projects[0], kpiTargets: { orders: 17 } }] };
    const next = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { orders: 12 } }]);
    expect(rebaseLegacyStage4Current(old, current, next).projects[0].kpiTargets).toEqual({ orders: 17 });
  });

  it('プロジェクト名変更と並び替えにIDで追従する', () => {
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
    ]);
    expect(rebaseLegacyStage4Current(old, current, next).projects).toEqual([
      { ...next.projects[0], kpiTargets: { y: 88 } },
      { ...next.projects[1], kpiTargets: { x: 99 } },
    ]);
  });

  it('追加プロジェクトを追加し、既存編集を維持する', () => {
    const old = baseline([{ projectId: 'p1', title: 'Alpha', kpiTargets: { x: 1 } }]);
    const current: Stage4Current = { projects: [{ ...old.projects[0], kpiTargets: { x: 7 } }] };
    const next = baseline([
      { projectId: 'p1', title: 'Alpha', kpiTargets: { x: 2 } },
      { projectId: 'p2', title: 'Beta', kpiTargets: { y: 3 } },
    ]);
    expect(rebaseLegacyStage4Current(old, current, next).projects).toEqual([
      { ...next.projects[0], kpiTargets: { x: 7 } }, next.projects[1],
    ]);
  });

  it('削除された編集済みプロジェクトは無言で捨てず、未編集行は取り除く', () => {
    const old = baseline([
      { projectId: 'p1', title: 'Edited', kpiTargets: { x: 1 } },
      { projectId: 'p2', title: 'Clean', kpiTargets: { y: 2 } },
    ]);
    const current: Stage4Current = { projects: [
      { ...old.projects[0], kpiTargets: { x: 7 } }, old.projects[1],
    ] };
    expect(rebaseLegacyStage4Current(old, current, baseline([])).projects).toEqual([
      { ...current.projects[0], sourceProjectRemoved: true },
    ]);
  });

  it('削除済みの保持データは次のSTAGE3更新を越えても残す', () => {
    const archived = { projectId: 'gone', title: 'Removed', sourceProjectRemoved: true, kpiTargets: { x: 7 } };
    const old = baseline([{ projectId: 'kept', title: 'Kept', kpiTargets: { y: 1 } }]);
    const current: Stage4Current = { projects: [{ ...archived }, { ...old.projects[0] }] };
    const next = baseline([{ projectId: 'kept', title: 'Kept', kpiTargets: { y: 2 } }]);
    expect(rebaseLegacyStage4Current(old, current, next).projects).toContainEqual(archived);
  });

  it('IDを持たない旧保存データもタイトルで互換照合する', () => {
    const old = baseline([{ title: 'Legacy', kpiTargets: { x: 1 } }]);
    const current: Stage4Current = { projects: [{ title: 'Legacy', kpiTargets: { x: 5 } }] };
    const next = baseline([{ projectId: 'p1', title: 'Legacy', kpiTargets: { x: 2 } }]);
    expect(rebaseLegacyStage4Current(old, current, next).projects[0]).toEqual({
      projectId: 'p1', title: 'Legacy', kpiTargets: { x: 5 },
    });
  });
});
