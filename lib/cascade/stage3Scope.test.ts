import { emptyWorkspaceState, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import {
  adjustmentDepartmentCountOf,
  departmentWorkBlockerOf,
  departmentWorkGapsOf,
  unwrittenStrategyBlockerOf,
} from '@/lib/cascade/stage3Scope';

const SALES = { name: '営業部', mission: '', projects: [] };
const DEV = { name: '開発部', mission: '', projects: [] };
const SALES_KEY = 'name:営業部';

function stateWith(overrides: Partial<WorkspaceState>): WorkspaceState {
  return { ...emptyWorkspaceState(), ...overrides } as WorkspaceState;
}

const initialDraftFor = (key: string) =>
  ({
    draftId: 'd1',
    kind: 'initial',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    departments: [],
    newProjects: [],
    generatedDepartmentKeys: [key],
  }) as unknown as WorkspaceState['drafts'][number];

describe('部門間調整の対象数と残りの作業', () => {
  it('戦略書の作成が残っている部門を、残りの作業として数える', () => {
    const gaps = departmentWorkGapsOf(
      [SALES, DEV],
      stateWith({ drafts: [initialDraftFor(SALES_KEY)], scopeDepartmentKeys: [SALES_KEY, 'name:開発部'] }),
    );
    expect(gaps).toEqual([{ departmentKey: 'name:開発部', name: '開発部', reason: 'strategy' }]);
  });

  it('プロジェクトの採否が未決定の部門を、残りの作業として数える', () => {
    const state = stateWith({
      drafts: [initialDraftFor(SALES_KEY)],
      projectSelections: [
        { departmentKey: SALES_KEY, departmentName: '営業部', candidateId: 'np-1', title: '新規A', decision: 'pending' },
      ],
    } as Partial<WorkspaceState>);
    expect(departmentWorkGapsOf([SALES], state)).toEqual([{ departmentKey: SALES_KEY, name: '営業部', reason: 'projects' }]);
  });

  it('作業が終わった部門は、残りの作業に数えない', () => {
    const state = stateWith({
      drafts: [initialDraftFor(SALES_KEY)],
      projectSelections: [
        { departmentKey: SALES_KEY, departmentName: '営業部', candidateId: 'np-1', title: '新規A', decision: 'discarded' },
      ],
    } as Partial<WorkspaceState>);
    expect(departmentWorkGapsOf([SALES], state)).toEqual([]);
  });

  it('採否が残っている部門があれば、不要と判定せず案内する文を返し、無ければ null を返す', () => {
    expect(departmentWorkBlockerOf([])).toBeNull();
    const message = departmentWorkBlockerOf([{ departmentKey: SALES_KEY, name: '営業部', reason: 'projects' }]);
    expect(message).toContain('営業部（プロジェクトの採否）');
  });

  it('戦略書が未作成の対象は、対象に入れた以上、確定を止める文を返す', () => {
    expect(unwrittenStrategyBlockerOf([])).toBeNull();
    const message = unwrittenStrategyBlockerOf([{ departmentKey: 'name:開発部', name: '開発部', reason: 'strategy' }]);
    expect(message).toContain('開発部');
  });

  it('計画が無ければ、対象の部門数は0になる（分析は不要）', () => {
    expect(adjustmentDepartmentCountOf([SALES, DEV], emptyWorkspaceState())).toBe(0);
  });
});
