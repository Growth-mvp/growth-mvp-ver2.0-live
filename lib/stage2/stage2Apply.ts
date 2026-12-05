// STAGE2の入力操作を、既存のストア更新関数で入力欄へ直接反映する。保存はしない（画面の保存と同じ仕様）。
// 権限は画面と同じく管理者。書き込みの前後の確認（利用者・企業・戦略・版・対象値）は共通の処理を使う。
import { useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { useAiHighlightStore } from '@/store/aiHighlightStore';
import { useUserStore } from '@/store/userStore';
import { runGuardedWrite, type WriteOutcome } from '@/lib/aiOperations/guardedWrite';
import { useAiUndoStore, type AiWriteRecord } from '@/lib/aiOperations/aiUndoStore';
import { saveSentenceOf, waitForSaveSettled } from '@/lib/aiOperations/saveSettle';
import { saveStatusTypeOf } from '@/lib/strategy/saveStatus';
import type { Stage2Op } from './stage2Input';
import { isSavedStage2Op, planStage2Input } from './stage2InputChange';

export type Stage2ApplyResult = { ok: true; message: string } | { ok: false; message: string };

const STAGE2_KINDS = new Set<string>([
  'ceo.append',
  'ceo.set',
  'mvv.set',
  'target.add',
  'target.setBase',
  'target.update',
  'target.remove',
  'swot.add',
  'swot.replace',
  'swot.remove',
  'answer.set',
]);

/** 記録された操作がSTAGE2のものか（取り消しの照合と実行の振り分けに使う） */
export function isStage2Op(op: { kind: string }): op is Stage2Op {
  return STAGE2_KINDS.has(op.kind);
}

function appendLine(current: string | undefined, text: string): string {
  const cur = (current ?? '').replace(/\s+$/, '');
  return cur ? `${cur}\n${text}` : text;
}

/** 入力対象の全体の値。確認の前後で比べ、同じ項目が変わっていれば書き込まない */
export function stage2SignatureOf(op: Stage2Op, st: StrategyState): string {
  const s = st as unknown as Record<string, unknown>;
  switch (op.kind) {
    case 'ceo.append':
    case 'ceo.set':
      return JSON.stringify(st.ceoIntent ?? '');
    case 'mvv.set':
      return JSON.stringify(s[op.field] ?? '');
    case 'target.add':
      return JSON.stringify((st.companyTargets ?? []).map((t) => [t.id, t.label, t.dueYear ?? null]));
    case 'target.setBase':
    case 'target.update':
    case 'target.remove':
      return JSON.stringify((st.companyTargets ?? []).find((t) => t.id === op.id) ?? null);
    case 'swot.add':
    case 'swot.replace':
    case 'swot.remove':
      return JSON.stringify(s[op.field] ?? '');
    case 'answer.set':
      return JSON.stringify((st.answers12 ?? []).find((a) => a.id === op.questionId) ?? null);
  }
}

function writeStage2(op: Stage2Op): WriteOutcome {
  const st = useStrategyStore.getState();
  if (isSavedStage2Op(op)) {
    const change = planStage2Input(op, st, op.kind === 'target.add' ? globalThis.crypto.randomUUID() : '');
    if (!change.ok) return change;
    if (change.patch.companyTargets) st.setCompanyTargets(change.patch.companyTargets);
    else if (change.patch.answers12) st.setAnswers12(change.patch.answers12);
    else if ('field' in op) st.setSWOT({ [op.field]: change.patch[op.field] });
    return { ok: true, message: `${change.preview.target}を入力欄に反映しました。`, flash: change.flash, undo: change.undo };
  }
  switch (op.kind) {
    case 'ceo.append':
    case 'ceo.set': {
      const prev = st.ceoIntent ?? '';
      st.setCeoIntent(op.kind === 'ceo.append' ? appendLine(prev, op.text) : op.text);
      return {
        ok: true,
        message: op.kind === 'ceo.append' ? '経営者の思いに追記しました。' : '経営者の思いを修正しました。',
        flash: 'stage2.ceoIntent',
        undo: { kind: 'ceo.set', text: prev },
      };
    }
    case 'mvv.set': {
      const prev = ((st as unknown as Record<string, string | undefined>)[op.field]) ?? '';
      st.setMVV({ [op.field]: op.value } as never);
      const label = { mission: 'ミッション', vision: 'ビジョン', value: 'バリュー' }[op.field];
      return { ok: true, message: `${label}を入力欄に反映しました。`, flash: 'stage2.mvv', undo: { kind: 'mvv.set', field: op.field, value: prev } };
    }
    case 'target.remove': {
      const current = (st.companyTargets ?? []).find((t) => t.id === op.id);
      if (!current) return { ok: false, message: `「${op.label}」の目標が見つかりません。反映しませんでした。` };
      st.removeCompanyTarget(op.id);
      return { ok: true, message: `「${op.label}」の目標を削除しました。`, flash: 'stage2.targets', undo: null };
    }
  }
}

function recordStage2(op: Stage2Op, undo: Stage2Op, userId: string, label: string): AiWriteRecord | null {
  const now = useStrategyStore.getState();
  if (!now.companyId || !now.strategyId) {
    useAiUndoStore.getState().clear();
    return null;
  }
  const record: AiWriteRecord = {
    companyId: now.companyId,
    strategyId: now.strategyId,
    userId,
    op,
    undo,
    afterSignature: stage2SignatureOf(op, now),
    label,
  };
  useAiUndoStore.getState().record(record);
  return record;
}

/** 管理者の権限で、STAGE2の入力操作を入力欄へ反映する（経営者の思いは、サーバーでも管理者に限る） */
export async function applyStage2Op(op: Stage2Op, options: { settleMs?: number; recordUndo?: boolean } = {}): Promise<Stage2ApplyResult> {
  try {
    const guarded = await runGuardedWrite({
      minRole: 'admin',
      operation: op.kind.startsWith('ceo.') ? 'stage2.ceoIntent' : 'stage2.input',
      signature: (st) => stage2SignatureOf(op, st),
      write: () => writeStage2(op),
    });
    if (!guarded.ok) return guarded;
    if (guarded.flash) useAiHighlightStore.getState().flash(guarded.flash);

    const undo = guarded.undo as Stage2Op | null;
    const record =
      options.recordUndo !== false && undo ? recordStage2(op, undo, guarded.userId, guarded.message) : null;
    if (options.recordUndo !== false && !undo) useAiUndoStore.getState().clear();

    const status =
      options.settleMs === 0 ? saveStatusTypeOf(useStrategyStore.getState()) : await waitForSaveSettled(options.settleMs);
    // 待機中に変わっていれば、その取り消し情報は登録しない
    if (record && !isStage2RecordValid(record)) useAiUndoStore.getState().clear();
    return { ok: true, message: `${guarded.message}${saveSentenceOf(status)}` };
  } catch {
    return { ok: false, message: '反映の途中で問題が起きました。画面を再読み込みして、内容を確かめてください。' };
  }
}

function isStage2RecordValid(record: AiWriteRecord): boolean {
  const now = useStrategyStore.getState();
  return (
    now.companyId === record.companyId &&
    now.strategyId === record.strategyId &&
    useUserStore.getState().user?.id === record.userId &&
    stage2SignatureOf(record.op as Stage2Op, now) === record.afterSignature
  );
}
