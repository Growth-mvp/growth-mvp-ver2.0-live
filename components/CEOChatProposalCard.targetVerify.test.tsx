/**
 * @jest-environment jsdom
 */
/* 検証（シナリオ6）：入力案を作った後に、画面で選んでいる案件が Y に変わっても、承認は入力案の案件 X に対して行われる。 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OperationProposal } from '@/lib/aiOperations/instruction';
import { useOperationProposalStore } from '@/lib/aiOperations/proposalStore';
import { useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';
import { useConsultFocusStore } from '@/store/consultFocusStore';

const strategyState: Record<string, unknown> = {};
const mockUser = { role: 'member', companyId: 'company-1', user: { id: 'user-1' } };

jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'token-1', user: { id: 'user-1' } } } }) } },
}));
jest.mock('@/utils/supabase/strategy', () => ({
  getCommittedStrategyRowSnapshotByCompany: async () => null,
}));
jest.mock('@/store/strategyStore', () => ({
  useStrategyStore: { getState: () => strategyState },
  enqueueStrategySave: (task: () => Promise<unknown>) => task(),
}));
jest.mock('@/store/userStore', () => ({
  useUserStore: { getState: () => mockUser },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { default: CEOChatProposalCard } = require('./CEOChatProposalCard') as typeof import('./CEOChatProposalCard');

// 入力案：案件 own-1（新規商談の創出）の KPI「商談数」の実績を 5件 にする
const PROPOSAL = {
  kind: 'stage5.kr',
  pathname: '/execution',
  companyId: 'company-1',
  strategyId: 'strategy-1',
  projectId: 'own-1',
  departmentName: '営業部',
  projectTitle: '新規商談の創出',
  krId: 'kr-1',
  krLabel: '商談数',
  unit: '件',
  asOf: '2027-03',
  value: 5,
  beforeKey: '|',
  beforeValue: null,
  beforeAsOf: null,
} as unknown as OperationProposal;

beforeEach(() => {
  Object.assign(strategyState, {
    companyId: 'company-1',
    strategyId: 'strategy-1',
    dirty: false,
    revision: 7,
    departments: [
      {
        name: '営業部',
        projects: [
          { id: 'own-1', title: '新規商談の創出', ownerUserId: 'user-1', okrsV2: [{ id: 'kr-1', label: '商談数', unit: '件' }] },
          { id: 'view-1', title: '歩留まり改善', ownerUserId: 'user-9', okrsV2: [{ id: 'kr-2', label: '歩留まり', unit: '%' }] },
        ],
      },
    ],
  });
  useSelectedProjectStore.setState({ selection: null, consult: null, draft: null });
  useOperationProposalStore.getState().clearPending();
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 403,
    json: async () => ({ error: 'forbidden', reason: 'not-assignee' }),
  })) as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  mockUser.role = 'member';
  useConsultFocusStore.setState({ entries: {} });
  window.history.replaceState(null, '', '/');
  jest.restoreAllMocks();
});

describe('シナリオ6：承認は、入力案の案件に対して行われる（画面の選択が変わっても）', () => {
  it('案件Xの入力案を承認すると、選択が案件Yに変わっていても、承認APIには案件Xのidを送る', async () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/execution" onResult={onResult} />);
    expect(screen.getByText(/新規商談の創出/)).toBeTruthy();

    // 入力案の表示のあとで、画面の選択を案件Y（歩留まり改善）に変える
    act(() => {
      useSelectedProjectStore.getState().setSelection({
        companyId: 'company-1', strategyId: 'strategy-1', departmentId: 'd-2', projectId: 'view-1',
        projectTitle: '歩留まり改善', departmentName: '営業部',
      });
    });
    expect(useSelectedProjectStore.getState().selection?.projectId).toBe('view-1');

    fireEvent.click(screen.getByRole('button', { name: /承認/ }));
    await waitFor(() => expect(onResult).toHaveBeenCalled());

    const fetchMock = global.fetch as unknown as jest.Mock;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe('/api/ai-operations/authorize');
    const body = JSON.parse(init.body) as { projectId?: string; asOf?: string; operation?: string };
    expect(body).toMatchObject({ operation: 'stage5.kr', projectId: 'own-1', asOf: '2027-03' });
    expect(body.projectId).not.toBe('view-1');
    // 承認が拒否された（担当でない）ので、案件Xの名前で、保存しなかったことを伝える
    expect(onResult.mock.calls[0][0]).toContain('新規商談の創出');
    expect(onResult.mock.calls[0][0]).not.toContain('歩留まり改善');
  });
});

it.each(['stage4.plan', 'stage4.adopt'] as const)('画面依存の %s は施策を切り替えたら承認を破棄する', async (kind) => {
  const onResult = jest.fn();
  mockUser.role = 'manager';
  window.history.replaceState(null, '', '/okr?project=旧施策');
  const common = { pathname: '/okr' as const, companyId: 'company-1', strategyId: 'strategy-1', departmentName: '営業部',
    projectId: 'own-1', projectTitle: '新規商談の創出', viewedProjectId: 'own-1', expectedVersion: 1 };
  const proposal: OperationProposal = kind === 'stage4.plan'
    ? { ...common, kind, changes: [{ itemId: 'KPI:1', label: '商談数', before: '5件', after: '10件' }], edits: {} }
    : { ...common, kind };
  act(() => useConsultFocusStore.getState().setEntry('stage4-plan-document', {
    pathname: '/okr', stage: 4, projectId: 'view-1', strategyId: 'strategy-1',
  }));
  render(<CEOChatProposalCard proposal={proposal} pathname="/okr" onResult={onResult} />);
  fireEvent.click(screen.getByRole('button', { name: /承認/ }));
  await waitFor(() => expect(onResult).toHaveBeenCalledWith(expect.stringContaining('表示中の施策が切り替わった')));
  expect(global.fetch).not.toHaveBeenCalled();
});
