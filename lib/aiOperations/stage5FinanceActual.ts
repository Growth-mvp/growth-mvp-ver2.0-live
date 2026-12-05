import { normalizeDigits } from './stage4';
import { parseYenAmounts } from './instruction';
import { financeActualItemsOf, financeActualKeyOf } from '@/lib/stage5/financeActuals';
import { pickProject, type Stage4ProjectRef } from './stage4Client';
import { stableIdOf } from '@/lib/stage4/plan/projectResolver';
import { isListedOnExecution } from '@/lib/stage5/stoppedActuals';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import type { OperationProposal } from './instruction';

export type Stage5FinanceActualIntent = { year: number; month: number; amountYen: number };

function financeProjectRefsOf(departments: unknown): Stage4ProjectRef[] {
  const out: Stage4ProjectRef[] = [];
  for (const department of Array.isArray(departments) ? departments : []) {
    const name = String((department as { name?: unknown }).name ?? '');
    const projects = (department as { projects?: unknown }).projects;
    for (const project of Array.isArray(projects) ? projects : []) {
      const id = stableIdOf(project as Record<string, unknown>);
      const title = String((project as { title?: unknown }).title ?? '').trim();
      if (id && title && isListedOnExecution(project)) out.push({ projectId: id, title, departmentName: name });
    }
  }
  return out;
}

const ACTUAL_PATTERN = /((?:19|20)\d{2})年(0?[1-9]|1[0-2])月(?:の)?(?:財務実績|財務項目の実績)を(.+?)で登録して$/;

/** Explicitly dated finance actual command; ordinary discussion is left untouched. */
export function parseStage5FinanceActualIntent(text: string): Stage5FinanceActualIntent | null {
  const normalized = normalizeDigits(text.trim().replace(/[。.]$/, ''));
  const match = normalized.match(ACTUAL_PATTERN);
  if (!match) return null;
  const amounts = parseYenAmounts(match[3]);
  if (amounts.length !== 1 || amounts[0] < 0 || amounts[0] > Number.MAX_SAFE_INTEGER) return null;
  return { year: Number(match[1]), month: Number(match[2]), amountYen: amounts[0] };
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
}): RequestResult {
  // 過去実績は中止済み施策にも登録できる（中止月の判定は承認APIと保存処理で行う）。
  const projects = financeProjectRefsOf(args.departments);
  const project = pickProject(args.text, projects, args.selectedProjectId, args.contextTitle);
  if (!project) return { kind: 'message', text: 'どの施策の財務実績か教えてください。施策名を含めて指示してください。' };
  const depts = Array.isArray(args.departments) ? args.departments as Array<{ projects?: unknown[] }> : [];
  const projectLocation = locateProject(depts, project.projectId);
  if (!projectLocation.ok) return { kind: 'message', text: '対象施策を一意に確認できませんでした。再読み込みしてください。' };
  const itemProject = (depts[projectLocation.di].projects ?? [])[projectLocation.pi];
  const items = financeActualItemsOf(itemProject as Parameters<typeof financeActualItemsOf>[0]);
  const recordable = items.filter((i) => i.recordable);
  const quoted = [...args.text.matchAll(/「([^」]{1,100})」/g)].map((m) => m[1].trim());
  const itemLabel = [...quoted].reverse().find((q) => recordable.some((i) => i.label === q));
  const candidates = itemLabel ? recordable.filter((i) => i.label === itemLabel) : recordable;
  if (candidates.length === 0) {
    const excluded = items.filter((i) => !i.recordable).map((i) => `${i.label}（${i.unrecordableReason}）`);
    return { kind: 'message', text: excluded.length ? `登録できる財務項目がありません。${excluded.join('、')}` : `「${project.title}」に登録できる財務項目がありません。` };
  }
  if (candidates.length > 1) {
    return { kind: 'message', text: `どの財務項目の実績か教えてください：「${candidates.map((i) => i.label).join('」「')}」` };
  }
  const item = candidates[0];
  const ym = `${args.intent.year}-${String(args.intent.month).padStart(2, '0')}`;
  const actual = item.actuals.find((entry) => entry.ym === ym) ?? null;
  if (actual?.amountYen === args.intent.amountYen) {
    return { kind: 'message', text: `「${project.title}」の${item.label}、${ym}の財務実績はすでに同じ金額です。` };
  }
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage5.financeActual', pathname: '/execution', companyId: args.companyId, strategyId: args.strategyId,
      projectId: project.projectId, projectTitle: project.title, departmentName: project.departmentName,
      itemKey: item.itemKey, itemLabel: item.label, ym, amountYen: args.intent.amountYen,
      beforeKey: financeActualKeyOf(actual), beforeAmountYen: actual?.amountYen ?? null,
      ...(actual?.note ? { note: actual.note } : {}),
    },
  };
}

export function currentStage5FinanceKey(departments: unknown, projectId: string, itemKey: string, ym: string): string {
  const list = Array.isArray(departments) ? departments : [];
  const loc = locateProject(list, projectId);
  if (!loc.ok) return '';
  const project = ((list[loc.di] as { projects?: unknown[] }).projects ?? [])[loc.pi];
  const item = financeActualItemsOf(project as Parameters<typeof financeActualItemsOf>[0]).find((i) => i.itemKey === itemKey && i.recordable);
  if (!item) return '';
  return financeActualKeyOf(item.actuals.find((a) => a.ym === ym));
}
