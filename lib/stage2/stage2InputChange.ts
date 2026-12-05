import type { CompanyTarget } from '@/types/strategy';
import type { StrategyState } from '@/store/strategyStore';
import { reconcileWithConfirmed, selectionOf } from '@/lib/swot/candidatePool';
import { getStage2QuestionById } from './questions12';
import type { Stage2Op, SwotField } from './stage2Input';

export type SavedStage2Op = Extract<Stage2Op, {
  kind: 'swot.add' | 'swot.replace' | 'swot.remove' | 'target.add' | 'target.setBase' | 'target.update' | 'answer.set';
}>;

export function isSavedStage2Op(op: Stage2Op): op is SavedStage2Op {
  return op.kind.startsWith('swot.') || op.kind === 'answer.set' ||
    op.kind === 'target.add' || op.kind === 'target.setBase' || op.kind === 'target.update';
}

export type Stage2InputFields = Partial<Pick<StrategyState, SwotField | 'companyTargets' | 'answers12' | 'swotSuggestions'>>;

export type Stage2InputPreview = { target: string; before: string; after: string };
type Change = {
  ok: true;
  preview: Stage2InputPreview;
  patch: Stage2InputFields;
  flash: string;
  undo: Stage2Op;
};
type Failure = { ok: false; message: string };

const SWOT_LABEL: Record<SwotField, string> = { strength: '強み', weakness: '弱み', opportunity: '機会', threat: '脅威' };
const unchanged: Failure = { ok: false, message: '同じ内容が既に入力されています。' };
const missingTarget: Failure = { ok: false, message: '目標を特定できません。対象の目標名と年度を確認してください。' };

export function syncSwotSelection<T extends { selection?: unknown }>(
  suggestions: T | undefined,
  kind: 'opportunity' | 'threat',
  lines: string[],
): T | undefined {
  if (!suggestions) return suggestions;
  const { selection } = reconcileWithConfirmed(selectionOf(suggestions), kind, lines, new Date().toISOString());
  return { ...suggestions, selection };
}

export function sameStage2Preview(a: Stage2InputPreview, b: Stage2InputPreview): boolean {
  return a.target === b.target && a.before === b.before && a.after === b.after;
}

function targetValue(target: Pick<CompanyTarget, 'base' | 'unit' | 'dueYear'>): string {
  return String(target.base) + target.unit + (target.dueYear ? `（${target.dueYear}年度）` : '');
}

/** 確認に表示する差分と、既存の項目・メタデータを保持する更新を同時に組み立てる。 */
export function planStage2Input(
  op: SavedStage2Op,
  state: Stage2InputFields,
  newTargetId = '',
): Change | Failure {
  switch (op.kind) {
    case 'swot.add':
    case 'swot.replace':
    case 'swot.remove': {
      const before = state[op.field] ?? '';
      const lines = before.split('\n');
      const oldLine = op.kind === 'swot.replace' ? op.from : op.text;
      let after: string;
      let undo: Stage2Op;
      if (op.kind === 'swot.add') {
        if (lines.some((line) => line.trim() === op.text)) return unchanged;
        after = before.trim() ? `${before.trimEnd()}\n${op.text}` : op.text;
        undo = { kind: 'swot.remove', field: op.field, text: op.text };
      } else {
        const hits = lines.filter((line) => line.trim() === oldLine);
        if (hits.length !== 1) return { ok: false, message: 'SWOTの対象を1件に特定できません。項目の全文を指定してください。' };
        const index = lines.findIndex((line) => line.trim() === oldLine);
        if (op.kind === 'swot.replace') {
          if (lines.some((line) => line.trim() === op.to)) return unchanged;
          lines[index] = op.to;
          undo = { kind: 'swot.replace', field: op.field, from: op.to, to: op.from };
        } else {
          lines.splice(index, 1);
          undo = { kind: 'swot.add', field: op.field, text: op.text };
        }
        after = lines.join('\n');
      }
      const patch: Stage2InputFields = { [op.field]: after };
      if ((op.field === 'opportunity' || op.field === 'threat') && state.swotSuggestions) {
        patch.swotSuggestions = syncSwotSelection(state.swotSuggestions, op.field, after.split('\n'));
      }
      return { ok: true, preview: { target: `SWOTの${SWOT_LABEL[op.field]}`, before, after }, patch, flash: `stage2.swot.${op.field}`, undo };
    }
    case 'target.add': {
      const targets = state.companyTargets ?? [];
      if (targets.some((t) => t.label.trim() === op.label && (t.dueYear == null || op.dueYear == null || t.dueYear === op.dueYear))) {
        return { ok: false, message: '同名の目標があります。更新する目標の名前と年度を確認してください。' };
      }
      const target: CompanyTarget = {
        id: newTargetId, label: op.label, unit: op.unit, base: op.base,
        ...(op.dueYear === undefined ? {} : { dueYear: op.dueYear }),
        priority: 3, rationale: '', linkedIssueIds: [],
      };
      return {
        ok: true, preview: { target: `業績目標「${target.label}」の追加`, before: '', after: targetValue(target) },
        patch: { companyTargets: [...targets, target] }, flash: `stage2.target.${target.id}`,
        undo: { kind: 'target.remove', id: target.id, label: target.label },
      };
    }
    case 'target.setBase':
    case 'target.update': {
      const targets = state.companyTargets ?? [];
      const found = targets.filter((t) => t.id === op.id);
      if (found.length !== 1) return missingTarget;
      const current = found[0];
      if (current.label !== op.label || (op.kind === 'target.setBase' && current.unit !== op.unit)) return missingTarget;
      if (op.kind === 'target.update' && targets.some((t) => t.id !== op.id && t.label === current.label && t.dueYear === op.dueYear)) {
        return { ok: false, message: '変更先の年度に同名の目標があります。' };
      }
      const next = { ...current, ...(op.kind === 'target.setBase' ? { base: op.base } : { dueYear: op.dueYear }) };
      const before = targetValue(current);
      const after = targetValue(next);
      if (before === after) return unchanged;
      return {
        ok: true, preview: { target: `業績目標「${current.label}」`, before, after },
        patch: { companyTargets: targets.map((t) => t === current ? next : t) }, flash: `stage2.target.${op.id}`,
        undo: op.kind === 'target.setBase' ? { ...op, base: current.base } : { ...op, dueYear: current.dueYear },
      };
    }
    case 'answer.set': {
      const question = getStage2QuestionById(op.questionId);
      const answers = state.answers12 ?? [];
      const found = answers.filter((a) => a.id === op.questionId);
      if (!question || found.length !== 1 || answers.length !== 12) return { ok: false, message: '回答する問いを特定できません。STAGE2の画面で12の問いを読み込んでから、もう一度お試しください。' };
      const current = found[0];
      const before = String(current?.answer ?? '').trim();
      if (before === op.text) return unchanged;
      const next = { ...current, id: question.id, question: question.question, answer: op.text };
      return {
        ok: true, preview: { target: `12の問い（${question.id}） ${question.question}`, before, after: op.text },
        patch: { answers12: answers.map((a) => a === current ? next : a) },
        flash: `stage2.question.${question.id}`, undo: { ...op, text: before },
      };
    }
  }
}
