import { writeOperationsEnabled, writeOperationsEnabledFrom, WRITE_OPERATIONS_OFF_MESSAGE } from './writeGate';
import { useOperationProposalStore } from './proposalStore';
import { applyDirectProposal } from './applyDirect';
import type { OperationProposal } from './instruction';

const ORIGINAL = process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS;
afterEach(() => {
  process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = ORIGINAL;
  useOperationProposalStore.getState().clearPending();
});

describe('自律操作の公開スイッチ（既定はOFF）', () => {
  it('false のときだけ止める（未設定・それ以外は有効＝既存の自律操作を止めない）', () => {
    expect(writeOperationsEnabledFrom(undefined)).toBe(true);
    expect(writeOperationsEnabledFrom('')).toBe(true);
    expect(writeOperationsEnabledFrom('true')).toBe(true);
    expect(writeOperationsEnabledFrom('false')).toBe(false);
  });

  it('OFFのとき、入力案を承認待ちにしない（保存の入口に届かない）', () => {
    process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = 'false';
    expect(writeOperationsEnabled()).toBe(false);
    useOperationProposalStore.getState().setPending({ kind: 'stage1.issue', title: 'x' } as unknown as OperationProposal);
    expect(useOperationProposalStore.getState().pending).toBeNull();
  });

  it('OFFのとき、直接反映は保存せずに、公開していない旨を返す', async () => {
    process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = 'false';
    const r = await applyDirectProposal({ kind: 'stage1.issue', title: 'x' } as unknown as OperationProposal);
    expect(r).toEqual({ ok: false, message: WRITE_OPERATIONS_OFF_MESSAGE });
  });

  it('既定（未設定）のときは、入力案を承認待ちにする（既存の動作）', () => {
    delete process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS;
    useOperationProposalStore.getState().setPending({ kind: 'stage1.issue', title: 'x' } as unknown as OperationProposal);
    expect(useOperationProposalStore.getState().pending).not.toBeNull();
  });
});
