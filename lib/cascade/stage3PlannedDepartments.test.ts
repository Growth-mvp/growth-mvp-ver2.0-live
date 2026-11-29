import { planInputsOf, previewPlannedDepartments } from './stage3PlannedDepartments';
import { plannedProjectIdOf } from './stage3Confirm';
import { emptyWorkspaceState, type WorkspaceState } from './stage3StrategyBook';

const official = [
  { id: 'd-sales', name: '営業部', mission: '既存顧客の深耕', finalized: true, projects: [{ id: 'p-1', title: '既存顧客の再受注施策' }] },
  { id: 'd-mkt', name: 'マーケティング部', mission: '見込み客の獲得', finalized: true, projects: [{ id: 'p-2', title: '既存顧客向けセミナー' }] },
];

const adopted = (): WorkspaceState => ({
  ...emptyWorkspaceState(),
  drafts: [
    {
      draftId: 'draft-r1',
      kind: 'regenerated',
      version: 1,
      createdAt: '2026-11-12T00:00:00.000Z',
      departments: official,
      newProjects: [{ departmentKey: 'id:d-sales', candidateId: 'np-1a2b3c4d', project: { title: '新規の配送施策', reason: '理由' } }],
    },
  ],
  projectSelections: [{ departmentKey: 'id:d-sales', departmentName: '営業部', candidateId: 'np-1a2b3c4d', title: '新規の配送施策', decision: 'applied' }],
});

describe('確定前の計画（採用した新規プロジェクトを含む）', () => {
  it('採用した新規プロジェクトのIDは候補IDから決まり、何度作っても同じ', () => {
    const first = previewPlannedDepartments(adopted(), official);
    const second = previewPlannedDepartments(adopted(), official);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const sales = first.departments[0] as { projects: Array<{ id: string; sourceCandidateId?: string }> };
    expect(sales.projects[1]).toMatchObject({ id: plannedProjectIdOf('np-1a2b3c4d'), sourceCandidateId: 'np-1a2b3c4d' });
    expect(second.departments).toEqual(first.departments);
  });

  it('既存の計画は、IDも内容も変えない', () => {
    const plan = previewPlannedDepartments(adopted(), official);
    if (!plan.ok) throw new Error('preview must succeed');
    expect((plan.departments[0] as { projects: unknown[] }).projects[0]).toEqual(official[0].projects[0]);
  });

  it('採用が無ければ、計画は正式データと同じ（新規の候補は計画に入らない）', () => {
    const plan = previewPlannedDepartments({ ...emptyWorkspaceState() }, official);
    expect(plan).toEqual({ ok: true, departments: official });
  });

  it('採用の候補が見つからない状態は、計画の入力を作らない', () => {
    const broken = { ...adopted(), drafts: [] };
    expect(planInputsOf(broken, official)).toEqual({ ok: false, error: 'candidate_missing' });
    expect(previewPlannedDepartments(broken, official)).toEqual({ ok: false });
  });
});
