import 'server-only';
import { canChangeFinanceActual, effectItemKey, financeActualItemsOf, financeActualKeyOf } from './financeActuals';
import { actualMonthRefusal, isListedOnExecution } from './stoppedActuals';

type Query = {
  select(columns: string): Query;
  eq(column: string, value: unknown): Query;
  maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
};

export type FinanceActualAuthorizeResult = { ok: true } | { ok: false; reason: 'query-failed' | 'project-missing' | 'item-missing' | 'month-refused' | 'actual-changed' };

export async function authorizeFinanceActual(
  admin: { from(table: string): unknown },
  args: { companyId: string; strategyId: string; projectId: string; itemKey: string; ym: string; expectedBeforeKey: string; additionalCostBeforeKey?: string },
): Promise<FinanceActualAuthorizeResult> {
  const result = await (admin.from('strategy_data') as Query)
    .select('departments')
    .eq('id', args.strategyId)
    .eq('company_id', args.companyId)
    .maybeSingle();
  if (result.error) return { ok: false, reason: 'query-failed' };
  const departments = (result.data as { departments?: unknown } | null)?.departments;
  const projects = (Array.isArray(departments) ? departments : []).flatMap((d) => {
    const items = (d as { projects?: unknown })?.projects;
    return Array.isArray(items) ? items : [];
  });
  const matches = projects.filter((p) => String((p as { id?: unknown })?.id ?? '') === args.projectId);
  if (matches.length !== 1) return { ok: false, reason: 'project-missing' };
  const project = matches[0] as Parameters<typeof financeActualItemsOf>[0];
  if (!isListedOnExecution(project)) return { ok: false, reason: 'project-missing' };
  const refusal = actualMonthRefusal(project, args.ym);
  if (refusal) return { ok: false, reason: 'month-refused' };
  const items = financeActualItemsOf(project);
  const keys = [[args.itemKey, args.expectedBeforeKey]];
  if (args.additionalCostBeforeKey !== undefined) keys.push([effectItemKey('COST_INCREASE'), args.additionalCostBeforeKey]);
  for (const [itemKey, expectedKey] of keys) {
    const item = items.find((i) => i.itemKey === itemKey && canChangeFinanceActual(i, args.ym));
    if (!item) return { ok: false, reason: 'item-missing' };
    if (financeActualKeyOf(item.actuals.find((a) => a.ym === args.ym)) !== expectedKey) return { ok: false, reason: 'actual-changed' };
  }
  return { ok: true };
}
