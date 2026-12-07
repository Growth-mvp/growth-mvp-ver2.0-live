import { useAiUndoStore } from '@/lib/aiOperations/aiUndoStore';
import type { OperationProposal } from '@/lib/aiOperations/instruction';
import { useAiHighlightStore } from '@/store/aiHighlightStore';
import { enqueueStrategySave, useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import { supabase } from '@/utils/supabase/client';
import { getCommittedStrategyRowSnapshotByCompany } from '@/utils/supabase/strategy';
import { planStage2Input, sameStage2Preview, type SavedStage2Op, type Stage2InputFields } from './stage2InputChange';

type Proposal = Extract<OperationProposal, { kind: 'stage2.input' }>;
type Result = { message: string; discard: boolean; saved?: boolean };

const SCOPE_CHANGED = '企業・戦略または利用者が切り替わったため、入力案を破棄しました。';
const TARGET_CHANGED = '入力案を作った後にデータが変わったため、保存しませんでした。内容を確かめて、再度指示してください。';
const ADMIN_REQUIRED = 'この操作は管理者が行えます。内容は管理者に依頼してください。';
const SAVE_UNVERIFIED = '保存結果を確認できませんでした。画面を再読み込みして、対象の内容を確かめてください。';

const epochOf = (st: StrategyState) => ({ companyId: st.companyId, strategyId: st.strategyId, revision: st.revision });

export function prepareStage2InputProposal(
  op: SavedStage2Op, before: StrategyState, current: StrategyState, userId: string, pathname: string,
): { proposal: Proposal } | Result {
  const { companyId, strategyId, revision } = epochOf(before);
  if (!companyId || !strategyId || typeof revision !== 'number' || current.pendingCompanyId ||
      current.companyId !== companyId || current.strategyId !== strategyId) return { message: SCOPE_CHANGED, discard: true };
  if (current.revision !== revision) return { message: TARGET_CHANGED, discard: true };
  const change = planStage2Input(op, before);
  if (!change.ok) return { message: change.message, discard: true };
  const latest = planStage2Input(op, current);
  if (!latest.ok || !sameStage2Preview(change.preview, latest.preview)) return { message: TARGET_CHANGED, discard: true };
  return { proposal: { kind: 'stage2.input', pathname, companyId, strategyId, revision, userId, op, preview: change.preview } };
}

export async function approveStage2Input(proposal: Proposal, stillPending: () => boolean): Promise<Result> {
  return enqueueStrategySave(async () => {
    const inScope = () => {
      const now = useStrategyStore.getState();
      const user = useUserStore.getState();
      return now.companyId === proposal.companyId && now.strategyId === proposal.strategyId &&
        !now.pendingCompanyId && user.companyId === proposal.companyId && user.user?.id === proposal.userId;
    };

    try {
      const { data } = await supabase.auth.getSession();
      if (!stillPending() || !inScope() || data.session?.user.id !== proposal.userId) return { message: SCOPE_CHANGED, discard: true };
      if (useUserStore.getState().role !== 'admin') return { message: ADMIN_REQUIRED, discard: true };
      const before = useStrategyStore.getState();
      const change = planStage2Input(proposal.op, before);
      if (before.revision !== proposal.revision || !change.ok || !sameStage2Preview(change.preview, proposal.preview)) {
        return { message: TARGET_CHANGED, discard: true };
      }
      if (before.dirty || before.boot?.isSaving || before._loadingSave) {
        return { message: '未保存の変更があります。画面の保存が完了してから、入力をもう一度指示してください。', discard: false };
      }

      const response = await fetch('/api/ai-operations/stage2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify({ companyId: proposal.companyId, strategyId: proposal.strategyId,
          revision: proposal.revision, op: proposal.op, preview: proposal.preview }),
      });
      if (!inScope()) return { message: SCOPE_CHANGED, discard: true };
      if (response.status === 409) return { message: TARGET_CHANGED, discard: true };
      if (response.status === 401 || response.status === 403) return { message: ADMIN_REQUIRED, discard: true };
      if (!response.ok) return { message: SAVE_UNVERIFIED, discard: false };
      const { patch, revision, flash } = await response.json() as { patch: Stage2InputFields; revision: number; flash: string };
      if (!inScope()) return { message: SCOPE_CHANGED, discard: true };
      if (revision !== proposal.revision + 1 || !patch || typeof flash !== 'string') {
        return { message: SAVE_UNVERIFIED, discard: false };
      }
      const committed = await getCommittedStrategyRowSnapshotByCompany(proposal.companyId);
      const snapshot = committed.snapshot;
      if (committed.error || !snapshot || snapshot.revision !== revision ||
          snapshot.strategyId !== proposal.strategyId || snapshot.companyId !== proposal.companyId) {
        return { message: SAVE_UNVERIFIED, discard: false };
      }
      useAiUndoStore.getState().clear();
      if (!useStrategyStore.getState().syncStage2InputSave(before, patch, revision, snapshot as Record<string, unknown>)) {
        return { message: '承認した内容は保存されました。編集中に画面の状態が変わったため、最新の表示を確認してください。', discard: true };
      }
      useAiHighlightStore.getState().flash(flash);
      return { message: `${proposal.preview.target}の変更を保存しました。`, discard: true, saved: true };
    } catch {
      return { message: SAVE_UNVERIFIED, discard: false };
    }
  });
}
