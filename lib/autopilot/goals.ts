import { z } from 'zod';
import type { CompanyTarget } from '@/types/strategy';

const normalizedText = z.string().trim().transform((value) => value.normalize('NFKC').replace(/−/gu, '-'));
const amount = normalizedText.pipe(z.string().regex(/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?$/u))
  .transform((value) => Number(value.replace(/,/gu, '')))
  .refine((value) => Number.isSafeInteger(Math.round(value * 1_000_000)));

export const goalFieldsSchema = z.object({
  year: normalizedText.pipe(z.string().regex(/^\d{4}$/u)).transform(Number).pipe(z.number().int().min(1900).max(2200)),
  revenue: amount.refine((value) => value > 0),
  operatingProfit: amount,
});

const metrics = ['revenue', 'operatingProfit'] as const;
const labels = { revenue: '売上高', operatingProfit: '営業利益' };
const factors: Record<string, number> = { 円: 1, 千円: 1_000, 万円: 10_000, 百万円: 1_000_000, 億円: 100_000_000 };

function targetOf(targets: CompanyTarget[], metric: keyof typeof labels, year?: number) {
  const label = metric === 'revenue' ? /^(?:連結)?売上(?:高|収益)?$/u : /^(?:連結)?営業利益$/u;
  const candidates = targets.filter((target) => label.test(target.label.trim()));
  return candidates.find((target) => target.dueYear === year && year !== undefined) ??
    candidates.find((target) => Number.isFinite(target.base) && !!factors[target.unit]) ?? candidates[0];
}

export function initialGoalFields(targets: CompanyTarget[]) {
  const revenue = targetOf(targets, 'revenue');
  const profit = targetOf(targets, 'operatingProfit', revenue?.dueYear);
  const year = revenue?.dueYear ?? profit?.dueYear;
  const amountOf = (goal?: CompanyTarget) => goal && factors[goal.unit] && Number.isFinite(goal.base) &&
    (goal.dueYear === year || goal.dueYear === undefined) ? String(goal.base * factors[goal.unit] / 1_000_000) : '';
  return { year: year ? String(year) : '', revenue: amountOf(revenue), operatingProfit: amountOf(profit) };
}

/** Writes the same target entries the STAGE2 input screen uses. Existing metric IDs and other goals are preserved. */
export function applyGoals(targets: CompanyTarget[], fields: z.output<typeof goalFieldsSchema>) {
  const next = [...targets];
  for (const metric of metrics) {
    const prior = targetOf(next, metric, fields.year);
    if (prior?.dueYear === fields.year && prior.base * (factors[prior.unit] ?? NaN) === fields[metric] * 1_000_000) continue;
    const target: CompanyTarget = {
      ...(prior ?? {
        id: crypto.randomUUID(), label: labels[metric], priority: 4, linkedIssueIds: [],
        rationale: 'AutoPilot開始時に入力した業績目標',
      }),
      unit: '百万円', base: fields[metric], dueYear: fields.year,
      // Any old range belongs to the earlier target amount/unit.
      low: undefined, high: undefined,
    };
    if (prior) next[next.indexOf(prior)] = target;
    else next.push(target);
  }
  return next;
}
