/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OperationProposal } from '@/lib/aiOperations/instruction';
import { useOperationProposalStore } from '@/lib/aiOperations/proposalStore';

const mockSave = jest.fn();
const mockSyncStage2 = jest.fn();
const mockReadCommittedSnapshot = jest.fn();
const mockUser = { role: 'manager', companyId: 'company-1', user: { id: 'user-1' } };
const strategyState: Record<string, unknown> = {};

jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'token-1', user: { id: 'user-1' } } } }) } },
}));
jest.mock('@/utils/supabase/strategy', () => ({
  getCommittedStrategyRowSnapshotByCompany: (companyId: string) => mockReadCommittedSnapshot(companyId),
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

const PROPOSAL: OperationProposal = {
  kind: 'stage1.issue',
  pathname: '/stage1',
  companyId: 'company-1',
  strategyId: 'strategy-1',
  beforeTitles: ['既存顧客の離脱が増えている'],
  title: '新規顧客の獲得が鈍い',
  description: '',
};

const SAVE_FAILED = '保存されませんでした。';

function setScreen(over: Record<string, unknown> = {}) {
  Object.assign(strategyState, {
    companyId: 'company-1',
    strategyId: 'strategy-1',
    dirty: false,
    revision: 7,
    stage1Issues: [{ title: '既存顧客の離脱が増えている', description: '', linkedMetrics: [], scope: 'company' }],
    saveStrategyData: mockSave,
    ...over,
  });
}

function approveButton() {
  return screen.getByRole('button', { name: '承認して保存' });
}

beforeEach(() => {
  mockUser.role = 'manager';
  window.history.replaceState({}, '', '/');
  mockSave.mockReset();
  mockReadCommittedSnapshot.mockReset();
  mockSave.mockResolvedValue({ ok: true });
  setScreen();
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, revision: 7 }) })) as unknown as typeof fetch;
  act(() => useOperationProposalStore.getState().setPending(PROPOSAL));
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('入力案の承認：STAGE1 経営課題の追加', () => {
  it('承認すると、既存の経営課題に1件を加えて保存し、保存後に成功を伝える', async () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    expect(screen.getByText(/既存の経営課題は変わりません/)).toBeTruthy();
    fireEvent.click(approveButton());
    await waitFor(() => expect(onResult).toHaveBeenCalled());

    expect(mockSave).toHaveBeenCalledTimes(1);
    const call = mockSave.mock.calls[0][0];
    expect(call.conflictRetry).toBe(false);
    expect(call.patch.stage1Issues.map((i: { title: string }) => i.title)).toEqual(['既存顧客の離脱が増えている', '新規顧客の獲得が鈍い']);
    expect(onResult).toHaveBeenCalledWith('経営課題に「新規顧客の獲得が鈍い」を追加して保存しました。');
    expect(useOperationProposalStore.getState().pending).toBeNull();
  });

  it('保存に失敗したら、成功と伝えず、入力案を残す', async () => {
    mockSave.mockResolvedValue({ ok: false, reason: 'conflict' });
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(new RegExp(SAVE_FAILED))).toBeTruthy());
    expect(onResult).not.toHaveBeenCalled();
    expect(useOperationProposalStore.getState().pending).not.toBeNull();
  });

  it('承認の前に経営課題が変わっていたら、保存せず破棄する（他の利用者の編集を上書きしない）', async () => {
    setScreen({ stage1Issues: [{ title: '別の経営課題', description: '', linkedMetrics: [], scope: 'company' }] });
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult.mock.calls[0][0]).toContain('経営課題が変わったため、保存しません');
    expect(useOperationProposalStore.getState().pending).toBeNull();
  });

  it('企業が切り替わっていたら、保存せず破棄する', async () => {
    setScreen({ companyId: 'company-2' });
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult.mock.calls[0][0]).toContain('企業が切り替わった');
  });

  it('未保存の変更があれば、保存せず、入力案は残す', async () => {
    setScreen({ dirty: true });
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(/未保存の変更があるため/)).toBeTruthy());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('承認API（権限・所属）が拒否したら、保存しない', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) })) as unknown as typeof fetch;
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(/承認の確認ができませんでした/)).toBeTruthy());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe('入力案の承認：説明文と検証（文字数・重複・上限）', () => {
  it('説明文を編集すると、その内容で保存する', async () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    const description = screen.getAllByRole('textbox')[1] as HTMLTextAreaElement;
    fireEvent.change(description, { target: { value: '商談の数が減っていると話された。' } });
    fireEvent.click(approveButton());
    await waitFor(() => expect(onResult).toHaveBeenCalled());
    expect(mockSave.mock.calls[0][0].patch.stage1Issues.at(-1).description).toBe('商談の数が減っていると話された。');
  });

  it('説明文が300字を超えたら、保存せず、入力は残す', async () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    const description = screen.getAllByRole('textbox')[1] as HTMLTextAreaElement;
    fireEvent.change(description, { target: { value: 'あ'.repeat(301) } });
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(/説明文は300字以内/)).toBeTruthy());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    expect(useOperationProposalStore.getState().pending).not.toBeNull();
  });

  it('題名を、既存の経営課題と同じ内容に編集したら、保存せず、入力は残す（重複）', async () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={PROPOSAL} pathname="/stage1" onResult={onResult} />);
    const title = screen.getAllByRole('textbox')[0] as HTMLTextAreaElement;
    fireEvent.change(title, { target: { value: '既存顧客の離脱が増えている' } });
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(/同じ経営課題がすでにあるため/)).toBeTruthy());
    expect(mockSave).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });
});

describe('STAGE2の画面横断入力案', () => {
  const input: OperationProposal = {
    kind: 'stage2.input', pathname: '/stage6', userId: 'user-1', companyId: 'company-1', strategyId: 'strategy-1', revision: 7,
    op: { kind: 'swot.add', field: 'strength', text: '保守の速さ' },
    preview: { target: 'SWOTの強み', before: '技術力', after: '技術力\n保守の速さ' },
  };

  beforeEach(() => {
    mockUser.role = 'admin';
    window.history.replaceState({}, '', '/stage6');
    setScreen({ strength: '技術力', syncStage2InputSave: mockSyncStage2 });
    mockSyncStage2.mockReset();
    mockSyncStage2.mockReturnValue(true);
    act(() => useOperationProposalStore.getState().setPending(input));
  });

  it('差分を表示し、承認するまで通信せず、成功後に画面へ保存値を渡す', async () => {
    const patch = { strength: '技術力\n保守の速さ' };
    const snapshot = { companyId: 'company-1', strategyId: 'strategy-1', revision: 8, ...patch };
    mockReadCommittedSnapshot.mockResolvedValueOnce({ snapshot });
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => ({ patch, revision: 8, flash: 'stage2.swot.strength' }) });
    const onResult = jest.fn();
    const onStage2Saved = jest.fn();
    render(<CEOChatProposalCard proposal={input} pathname="/stage6" onResult={onResult} onStage2Saved={onStage2Saved} />);
    expect(screen.getByText('現在の値')).toBeTruthy();
    expect(screen.getByText('変更後の値')).toBeTruthy();
    expect(global.fetch).not.toHaveBeenCalled();
    fireEvent.click(approveButton());
    await waitFor(() => expect(onStage2Saved).toHaveBeenCalledTimes(1));
    expect(mockReadCommittedSnapshot).toHaveBeenCalledWith('company-1');
    expect(mockSyncStage2).toHaveBeenCalledWith(strategyState, patch, 8, snapshot);
    expect(onResult).toHaveBeenCalledWith('SWOTの強みの変更を保存しました。');
    expect(useOperationProposalStore.getState().pending).toBeNull();
  });

  it('取り消すと保存を開始しない', () => {
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={input} pathname="/stage6" onResult={onResult} />);
    fireEvent.click(screen.getByRole('button', { name: '取り消す' }));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(useOperationProposalStore.getState().pending).toBeNull();
    expect(onResult).toHaveBeenCalledWith('入力案を取り消しました。保存していません。');
  });

  it('保存失敗時には画面に上書きせず、成功を伝えない', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 500 });
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={input} pathname="/stage6" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(screen.getByText(/保存結果を確認できませんでした/)).toBeTruthy());
    expect(mockSyncStage2).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('提案後に管理職に変わった場合は保存しない', async () => {
    mockUser.role = 'manager';
    const onResult = jest.fn();
    render(<CEOChatProposalCard proposal={input} pathname="/stage6" onResult={onResult} />);
    fireEvent.click(approveButton());
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(expect.stringContaining('管理者に依頼')));
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
