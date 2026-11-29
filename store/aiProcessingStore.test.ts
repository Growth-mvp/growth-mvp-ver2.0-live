import {
  clearAiProcesses,
  endAiProcess,
  beginAiProcess,
  latestTaskWithPrefix,
  runAiProcess,
  useAiProcessingStore,
} from './aiProcessingStore';

describe('aiProcessingStore', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearAiProcesses();
  });

  afterEach(() => {
    clearAiProcesses();
    jest.useRealTimers();
  });

  it('成功で終わると、完了表示が1.5秒だけ残ってから消える', () => {
    const id = beginAiProcess('stage2.draft', '作成しています', 'generate');
    endAiProcess(id, 'ok');
    expect(useAiProcessingStore.getState().tasks).toHaveLength(0);
    expect(useAiProcessingStore.getState().doneAt).not.toBeNull();
    jest.advanceTimersByTime(1500);
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
  });

  it('失敗で終わった場合は、完了表示を出さない', () => {
    const id = beginAiProcess('stage2.draft', '作成しています');
    endAiProcess(id, 'error');
    expect(useAiProcessingStore.getState().tasks).toHaveLength(0);
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
  });

  it('並行する処理の一方が終わっても、残りの処理がある間は完了表示にしない', () => {
    const first = beginAiProcess('stage2.draft', '作成しています');
    const second = beginAiProcess('stage4.draft', 'たたき台を作成しています', 'generate');
    endAiProcess(first, 'ok');
    expect(useAiProcessingStore.getState().tasks.map((t) => t.id)).toEqual([second]);
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
    endAiProcess(second, 'ok');
    expect(useAiProcessingStore.getState().doneAt).not.toBeNull();
  });

  it('終了が届かない処理は、5分後に完了とみなさず確認を促す表示に変わる', () => {
    beginAiProcess('stage2.draft', '作成しています');
    jest.advanceTimersByTime(5 * 60 * 1000 + 1);
    const state = useAiProcessingStore.getState();
    expect(state.tasks).toHaveLength(0);
    expect(state.stalled).toHaveLength(1);
    expect(state.stalled[0].label).toBe('作成しています');
    expect(state.doneAt).toBeNull();
  });

  it('期限切れの後に届いた終了は、成功として数えない', () => {
    const id = beginAiProcess('stage2.draft', '作成しています');
    jest.advanceTimersByTime(5 * 60 * 1000 + 1);
    endAiProcess(id, 'ok');
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
    expect(useAiProcessingStore.getState().stalled).toHaveLength(1);
  });

  it('確認を促す表示は、閉じると消える', () => {
    beginAiProcess('stage2.draft', '作成しています');
    jest.advanceTimersByTime(5 * 60 * 1000 + 1);
    const notice = useAiProcessingStore.getState().stalled[0];
    useAiProcessingStore.getState().dismissStalled(notice.id);
    expect(useAiProcessingStore.getState().stalled).toHaveLength(0);
  });

  it('runAiProcess は、失敗を投げ直し、表示を必ず消す', async () => {
    await expect(
      runAiProcess({ kind: 'stage1.import', label: '読み取っています' }, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(useAiProcessingStore.getState().tasks).toHaveLength(0);
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
  });

  it('runAiProcess は、結果が失敗と判定されたら完了表示を出さず、結果はそのまま返す', async () => {
    const result = await runAiProcess(
      { kind: 'stage5.assist', label: '作成しています' },
      async () => ({ ok: false, status: 500 }),
      (r) => !r.ok,
    );
    expect(result).toEqual({ ok: false, status: 500 });
    expect(useAiProcessingStore.getState().tasks).toHaveLength(0);
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
  });

  it('runAiProcess は、成功の結果をそのまま返す', async () => {
    const result = await runAiProcess({ kind: 'stage1.import', label: '読み取っています' }, async () => 42);
    expect(result).toBe(42);
    expect(useAiProcessingStore.getState().doneAt).not.toBeNull();
  });

  it('会社の切替やログアウトの時は、すべての表示を消し、後から届いた終了は無視する', () => {
    const id = beginAiProcess('stage2.draft', '作成しています');
    clearAiProcesses();
    expect(useAiProcessingStore.getState().tasks).toHaveLength(0);
    endAiProcess(id, 'ok');
    expect(useAiProcessingStore.getState().doneAt).toBeNull();
  });

  it('接頭辞で最新の処理を選ぶ', () => {
    beginAiProcess('stage2.draft', 'A');
    beginAiProcess('stage5.assist', 'B');
    beginAiProcess('stage2.ot', 'C');
    const tasks = useAiProcessingStore.getState().tasks;
    expect(latestTaskWithPrefix(tasks, 'stage2.')?.label).toBe('C');
    expect(latestTaskWithPrefix(tasks, 'report.')).toBeNull();
  });
});
