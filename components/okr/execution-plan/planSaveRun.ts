/* 「計画を保存」の一回分の処理：本文 → 財務効果 → 投資・追加費用の順に保存し、すべて終わってから結果を決める。
 * 保存中に入力された内容は上書き・消去しない（参照が変わった入力は残す）。既に保存できた項目は再保存しない。 */
import type { PersistResult } from '@/lib/stage4/plan/persistDraft';
import type { ExecutionHumanInvestment } from '@/types/strategy';
import type { FinanceAnswersByKind, FinanceDraftKind, FinanceSaveStep } from '@/lib/stage4/planView/financeBridge';
import { checkInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import { entryAfterBodyPersist, isDirty, type PlanDocEntry, type SaveFailure, type SaveRun } from './planDocEntry';

export type WriteResult = { ok: true } | { ok: false; message: string };

export type PlanSaveDeps = {
  updateEntry: (key: string, fn: (e: PlanDocEntry) => PlanDocEntry) => void;
  persistBody: (snapshot: PlanDocEntry) => Promise<PersistResult>;
  financeSteps: (answers: FinanceAnswersByKind) => FinanceSaveStep[];
  writeFinance: (step: FinanceSaveStep) => Promise<WriteResult>;
  financeLabelOf: (kind: FinanceDraftKind) => string;
  writeInvestments: (records: ExecutionHumanInvestment[], removeIds: string[]) => Promise<WriteResult>;
};

export type PlanSaveOutcome = { status: 'NOTHING' } | { status: 'BODY_FAILED' } | { status: 'DONE' } | { status: 'PARTIAL'; failed: SaveFailure[] };

/* 保存中かどうかを、同じ画面の中で二重に開始しないための印（同期的に判定する） */
export function createSaveGate() {
  const keys = new Set<string>();
  return {
    enter(key: string): boolean {
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    },
    leave(key: string): void {
      keys.delete(key);
    },
    busy(key: string): boolean {
      return keys.has(key);
    },
  };
}

/* 財務効果の入力のうち、保存に成功した種類を入力欄から消す（保存後も入力欄に残すのは、失敗した種類と、保存後に書き換えられた入力だけ） */
export function financeAnswersLeftAfterSave(
  current: FinanceAnswersByKind | undefined,
  saved: FinanceAnswersByKind,
  failedKinds: ReadonlySet<FinanceDraftKind>,
): FinanceAnswersByKind {
  const next: FinanceAnswersByKind = { ...(current ?? {}) };
  for (const kind of Object.keys(saved) as FinanceDraftKind[]) {
    if (!failedKinds.has(kind) && next[kind] === saved[kind]) delete next[kind];
  }
  return next;
}

const itemNameOf = (row: InvestmentRowDraft): string => row.name.trim() || '（名称未入力）';

export async function runPlanSave(args: { key: string; snapshot: PlanDocEntry; deps: PlanSaveDeps }): Promise<PlanSaveOutcome> {
  const { key, snapshot, deps } = args;
  const answers = snapshot.finance ?? {};
  const steps = deps.financeSteps(answers);
  const rows = snapshot.investments ?? [];
  const removeIds = snapshot.investmentRemovals ?? [];
  const bodyDirty = isDirty(snapshot);
  if (!bodyDirty && steps.length === 0 && rows.length === 0 && removeIds.length === 0) return { status: 'NOTHING' };

  deps.updateEntry(key, (e) => ({ ...e, saveRun: { status: 'SAVING' } }));

  if (bodyDirty) {
    deps.updateEntry(key, (e) => ({ ...e, save: { status: 'SAVING' } }));
    const result = await deps.persistBody(snapshot);
    deps.updateEntry(key, (e) => entryAfterBodyPersist(e, result, snapshot.plan.committed));
    if (result.status !== 'SAVED') {
      deps.updateEntry(key, (e) => ({ ...e, saveRun: null }));
      return { status: 'BODY_FAILED' };
    }
  }

  const failed: SaveFailure[] = [];
  const failedKinds = new Set<FinanceDraftKind>();
  let stopped = false;
  for (const step of steps) {
    const item = deps.financeLabelOf(step.kind);
    if (stopped) {
      if (!failedKinds.has(step.kind)) failed.push({ area: '財務効果', item, reason: '前の保存が止まったため、まだ保存していません' });
      failedKinds.add(step.kind);
      continue;
    }
    const out = await deps.writeFinance(step);
    if (!out.ok) {
      stopped = true;
      failed.push({ area: '財務効果', item, reason: out.message });
      failedKinds.add(step.kind);
    }
  }
  if (steps.length > 0 || Object.keys(answers).length > 0) {
    deps.updateEntry(key, (e) => ({ ...e, finance: financeAnswersLeftAfterSave(e.finance, answers, failedKinds) }));
  }

  const ready = rows.flatMap((row) => {
    const check = checkInvestmentRow(row);
    return check.ok ? [{ row, record: check.record }] : [];
  });
  for (const row of rows) {
    const check = checkInvestmentRow(row);
    if (!check.ok) failed.push({ area: '投資・追加費用', item: itemNameOf(row), reason: `未入力の項目があるため保存していません（${check.reasons.join('、')}）` });
  }
  if (ready.length > 0 || removeIds.length > 0) {
    const out = await deps.writeInvestments(
      ready.map((c) => c.record),
      removeIds,
    );
    if (out.ok) {
      const savedRows = ready.map((c) => c.row);
      deps.updateEntry(key, (e) => ({
        ...e,
        investments: (e.investments ?? []).filter((r) => !savedRows.includes(r)),
        investmentRemovals: (e.investmentRemovals ?? []).filter((id) => !removeIds.includes(id)),
      }));
    } else {
      for (const c of ready) failed.push({ area: '投資・追加費用', item: itemNameOf(c.row), reason: out.message });
      if (ready.length === 0) failed.push({ area: '投資・追加費用', item: `削除予定の投資明細${removeIds.length}件`, reason: out.message });
    }
  }

  const run: SaveRun = failed.length > 0 ? { status: 'PARTIAL', failed } : { status: 'DONE' };
  deps.updateEntry(key, (e) => ({ ...e, saveRun: run }));
  return failed.length > 0 ? { status: 'PARTIAL', failed } : { status: 'DONE' };
}
