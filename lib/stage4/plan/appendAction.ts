import { createHash } from 'node:crypto';
import { z } from 'zod';
export const APPEND_ACTION_KEY = '__aiAppendAction';
export const AppendActionSchema = z.object({ title: z.string().trim().min(1).max(80), ownerRole: z.string().trim().min(1).max(40), dueYm: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/) }).strict();
/** Append only; existing action numbers and fields remain unchanged. */
export function appendActionToBundle(bundle: Record<string, unknown>, raw: unknown): Record<string, unknown> {
  const input = AppendActionSchema.parse(raw);
  const copy = JSON.parse(JSON.stringify(bundle));
  const plan = copy.plan;
  if (!Array.isArray(plan?.section2?.actions)) throw new Error('invalid_plan');
  const actions = plan.section2.actions;
  if (actions.length >= 8 || actions.some((a: { title: string }) => a.title.trim() === input.title)) throw new Error('duplicate_or_limit');
  if (input.dueYm < plan.period.startYm || input.dueYm > plan.period.endYm) throw new Error('outside_period');
  const order = Math.max(0, ...actions.map((a: { order: number }) => a.order)) + 1;
  if (order > 8) throw new Error('limit');
  const action = { ...input, order, dependsOn: [], basis: 'PROPOSAL', sourceRefs: [], supportsKpiKeys: [], mechanism: null };
  actions.push(action);
  if (typeof copy.rawOutput === 'string') {
    const output = JSON.parse(copy.rawOutput);
    if (!Array.isArray(output.section2?.actions)) throw new Error('invalid_raw');
    output.section2.actions.push(action);
    copy.rawOutput = JSON.stringify(output);
    copy.rawOutputSha256 = createHash('sha256').update(copy.rawOutput).digest('hex');
  }
  return copy;
}
