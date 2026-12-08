import { normalizeDigits } from './stage4';
import { parseYenAmounts } from './instruction';
import { canChangeFinanceActual, effectItemKey, financeActualItemsOf, financeActualKeyOf } from '@/lib/stage5/financeActuals';
import type { Stage4ProjectRef } from './stage4Client';
import { resolveProjectTarget } from './projectTarget';
import { stableIdOf } from '@/lib/stage4/plan/projectResolver';
import { isListedOnExecution } from '@/lib/stage5/stoppedActuals';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import type { OperationProposal } from './instruction';

export type Stage5FinanceActualIntent = {
  year?: number;
  month: number;
  amountYen: number;
  kind?: 'REVENUE_UP' | 'COST_INCREASE' | 'COST_REDUCTION';
  grossMarginPct?: number;
  additionalCostYen?: number;
};

function financeProjectRefsOf(departments: unknown): Stage4ProjectRef[] {
  const out: Stage4ProjectRef[] = [];
  for (const department of Array.isArray(departments) ? departments : []) {
    const name = String((department as { name?: unknown }).name ?? '');
    const projects = (department as { projects?: unknown }).projects;
    for (const project of Array.isArray(projects) ? projects : []) {
      const id = stableIdOf(project as Record<string, unknown>);
      const title = String((project as { title?: unknown }).title ?? '').trim();
      if (id && title && isListedOnExecution(project)) {
        const owner = (project as { ownerUserId?: unknown }).ownerUserId;
        out.push({ projectId: id, title, departmentName: name, ownerUserId: typeof owner === 'string' ? owner : null });
      }
    }
  }
  return out;
}

const ACTUAL_PATTERN = /(?<!\d)(?:(19\d{2}|20\d{2})年\s*)?(0?[1-9]|1[0-2])月(?:の)?\s*(財務実績|財務項目の実績|売上(?:高)?実績|追加費用(?:の実績)?|(?:費用|原価|コスト)削減(?:の実績)?)を\s*(.+?)\s*(?:で|に|と)?(?:登録|修正|変更|更新)して(?:ください)?$/;
const VALUE = /^(?:\d[\d,]*(?:\.\d+)?\s*(?:億円?|百万円?|万円?|千円?|円)\s*)+$/;

function oneYenAmount(text: string): number | undefined {
  const clean = text.trim();
  if (!VALUE.test(clean)) return undefined;
  const amounts = parseYenAmounts(clean);
  return amounts.length === 1 && Number.isSafeInteger(amounts[0]) ? amounts[0] : undefined;
}

/** 財務実績への明示的な操作だけを、利用者が確認できる入力案にする。 */
export function parseStage5FinanceActualIntent(text: string): Stage5FinanceActualIntent | null {
  const normalized = normalizeDigits(text.trim().replace(/[。.]$/, '')).replaceAll('％', '%');
  const match = normalized.match(ACTUAL_PATTERN);
  if (!match) return null;
  const [, year, month, label, value] = match;
  const clauses = value.trim().split(/[、，]\s*|\s*,\s*(?=(?:実績)?粗利率|追加(?:販管)?費)/);
  const amountYen = oneYenAmount(clauses[0]);
  if (amountYen === undefined) return null;
  const kind = label.startsWith('売上') ? 'REVENUE_UP' : label.startsWith('追加') ? 'COST_INCREASE'
    : label.includes('削減') ? 'COST_REDUCTION' : undefined;
  const intent: Stage5FinanceActualIntent = { ...(year ? { year: Number(year) } : {}), month: Number(month), amountYen, ...(kind ? { kind } : {}) };
  for (const clause of clauses.slice(1)) {
    if (kind !== 'REVENUE_UP') return null;
    const margin = clause.match(/^(?:実績)?粗利率(?:を|は)?\s*(\d+(?:\.\d+)?)\s*%$/);
    const cost = clause.match(/^追加(?:販管)?費(?:用)?(?:を|は)?\s*(.+)$/);
    if (margin && intent.grossMarginPct === undefined && Number(margin[1]) <= 100) intent.grossMarginPct = Number(margin[1]);
    else if (cost && intent.additionalCostYen === undefined) {
      const amount = oneYenAmount(cost[1]);
      if (amount === undefined) return null;
      intent.additionalCostYen = amount;
    } else return null;
  }
  return intent;
}

type RequestResult =
  | { kind: 'message'; text: string }
  | { kind: 'proposal'; proposal: Extract<OperationProposal, { kind: 'stage5.financeActual' }> };

export function requestStage5FinanceActual(args: {
  text: string;
  intent: Stage5FinanceActualIntent;
  companyId: string;
  strategyId: string;
  departments: unknown;
  selectedProjectId: string | null;
  contextTitle: string | null;
  conversationProjectId?: string | null;
  userId?: string | null;
}): RequestResult {
  // 過去実績は中止済み施策にも登録できる（中止月の判定は承認APIと保存処理で行う）。
  const projects = financeProjectRefsOf(args.departments);
  const project = resolveProjectTarget({
    text: args.text,
    projects,
    viewedProjectId: args.selectedProjectId,
    viewedTitle: args.contextTitle,
    conversationProjectId: args.conversationProjectId,
    userId: args.userId,
  });
  if (!project) return { kind: 'message', text: 'どの施策の財務実績か教えてください。施策名を含めて指示してください。' };
  const depts = Array.isArray(args.departments) ? args.departments as Array<{ projects?: unknown[] }> : [];
  const projectLocation = locateProject(depts, project.projectId);
  if (!projectLocation.ok) return { kind: 'message', text: '対象施策を一意に確認できませんでした。再読み込みしてください。' };
  const itemProject = (depts[projectLocation.di].projects ?? [])[projectLocation.pi];
  const items = financeActualItemsOf(itemProject as Parameters<typeof financeActualItemsOf>[0]);
  const recordable = items.filter((i) => i.recordable);
  const quoted = [...args.text.matchAll(/「([^」]{1,100})」/g)].map((m) => m[1].trim());
  const itemLabel = [...quoted].reverse().find((q) => recordable.some((i) => i.label === q));
  const candidates = args.intent.kind ? recordable.filter((i) => i.kind === args.intent.kind)
    : itemLabel ? recordable.filter((i) => i.label === itemLabel) : recordable;
  if (candidates.length === 0) {
    const excluded = items.filter((i) => !i.recordable).map((i) => `${i.label}（${i.unrecordableReason}）`);
    return { kind: 'message', text: excluded.length ? `登録できる財務項目がありません。${excluded.join('、')}` : `「${project.title}」に登録できる財務項目がありません。` };
  }
  if (candidates.length > 1) {
    return { kind: 'message', text: `どの財務項目の実績か教えてください：「${candidates.map((i) => i.label).join('」「')}」` };
  }
  const item = candidates[0];
  const month = String(args.intent.month).padStart(2, '0');
  const possible = item.actuals.filter((entry) => entry.ym.endsWith(`-${month}`));
  const ym = args.intent.year ? `${args.intent.year}-${month}` : possible.length === 1 ? possible[0].ym : null;
  if (!ym) return { kind: 'message', text: '対象年を教えてください。年月を指定して、もう一度指示してください。' };
  const actual = item.actuals.find((entry) => entry.ym === ym) ?? null;
  const costItem = items.find((i) => i.itemKey === effectItemKey('COST_INCREASE'));
  if (args.intent.additionalCostYen !== undefined && costItem && !canChangeFinanceActual(costItem, ym)) {
    return { kind: 'message', text: '追加費用の登録先を特定できません。STAGE5の財務項目を確認してください。' };
  }
  const previousCost = costItem?.actuals.find((entry) => entry.ym === ym);
  const inlineSga = costItem ? undefined : args.intent.additionalCostYen;
  const costChange = costItem && args.intent.additionalCostYen !== undefined && args.intent.additionalCostYen !== previousCost?.amountYen
    ? { amountYen: args.intent.additionalCostYen, beforeAmountYen: previousCost?.amountYen ?? null, beforeKey: financeActualKeyOf(previousCost), note: previousCost?.note } : undefined;
  if (actual?.amountYen === args.intent.amountYen && !costChange
    && (args.intent.grossMarginPct === undefined || actual.grossMarginPct === args.intent.grossMarginPct)
    && (inlineSga === undefined || actual.additionalSgaYen === inlineSga)) {
    return { kind: 'message', text: `「${project.title}」の${item.label}、${ym}の財務実績は登録済みです。` };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage5.financeActual', pathname: '/execution', companyId: args.companyId, strategyId: args.strategyId,
      projectId: project.projectId, projectTitle: project.title, departmentName: project.departmentName,
      itemKey: item.itemKey, itemLabel: item.label, ym, amountYen: args.intent.amountYen,
      beforeKey: financeActualKeyOf(actual), beforeAmountYen: actual?.amountYen ?? null,
      ...(args.intent.grossMarginPct !== undefined ? { grossMarginPct: args.intent.grossMarginPct, beforeGrossMarginPct: actual?.grossMarginPct ?? null } : {}),
      ...(inlineSga !== undefined ? { additionalSgaYen: inlineSga, beforeAdditionalSgaYen: actual?.additionalSgaYen ?? null } : {}),
      ...(costChange ? { additionalCost: costChange } : {}),
      ...(actual?.note ? { note: actual.note } : {}),
    },
  };
}

export function currentStage5FinanceKey(departments: unknown, projectId: string, itemKey: string, ym: string): string {
  const list = Array.isArray(departments) ? departments : [];
  const loc = locateProject(list, projectId);
  if (!loc.ok) return '';
  const project = ((list[loc.di] as { projects?: unknown[] }).projects ?? [])[loc.pi];
  const item = financeActualItemsOf(project as Parameters<typeof financeActualItemsOf>[0]).find((i) => i.itemKey === itemKey && canChangeFinanceActual(i, ym));
  if (!item) return '';
  return financeActualKeyOf(item.actuals.find((a) => a.ym === ym));
}
