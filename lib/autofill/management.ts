import { z } from 'zod';
import type { StrategyState } from '@/store/strategyStore';
import type { BusinessSegment } from '@/types/strategy';
import type { SegmentDetails, ApplicableCandidate } from './filingCandidates';
import { segmentNameKey } from '@/lib/autopilot/reportableSegments';

export const policyKeys = ['ceoIntent', 'thought', 'mission', 'vision', 'value', 'strength', 'weakness'] as const;
export const policyLabels = {
  ceoIntent: '経営者の思い',
  thought: '理念・創業の精神・経営方針・中計',
  mission: 'Mission',
  vision: 'Vision',
  value: 'Value',
  strength: '強み',
  weakness: '弱み',
};
const source = z.string().min(1).max(2200);
export const policySchema = z.object({
  entries: z
    .array(
      z.object({
        key: z.enum(policyKeys),
        text: z.string().min(1).max(1800),
        source,
        kind: z.enum(['原文', '要約', 'AI提案', '要確認', '未開示']),
        basis: z.string().max(500).optional(),
        requiresSourceReview: z.boolean().optional(),
      }),
    )
    .max(40),
  targets: z
    .array(
      z.object({
        label: z.enum(['売上高', '営業利益']),
        unit: z.enum(['円', '千円', '百万円', '億円']),
        base: z.number().finite(),
        dueYear: z.number().int().min(1900).max(2200),
        scope: z.enum(['連結', '単体']),
        source,
      }),
    )
    .max(12),
});
export type Policy = z.infer<typeof policySchema>;
export function mergePolicy(...parts: (Policy | undefined)[]): Policy {
  const entries = parts.flatMap((p) => p?.entries ?? []);
  const rank = { 原文: 0, 要約: 1, AI提案: 2, 要確認: 3, 未開示: 4 };
  const statements = entries.filter((e) => e.key === 'thought' && e.kind === '原文');
  if (statements.length > 1) {
    const combined = [...new Set(statements.map((e) => e.text))].join('\n');
    const refs = [...new Set(statements.map((e) => e.source))].join('、');
    if (combined.length <= 1800 && refs.length <= 2200)
      entries.unshift({ ...statements[0], text: combined, source: refs });
  }
  const targets = parts.flatMap((p) => p?.targets ?? []);
  return {
    entries: entries
      .sort((a, b) => rank[a.kind] - rank[b.kind])
      .filter((e, i, a) => a.findIndex((x) => x.key === e.key) === i),
    targets: targets
      .filter(
        (t, i) =>
          targets.findIndex((x) => x.label === t.label && x.dueYear === t.dueYear) === i &&
          !targets.some(
            (x) =>
              x.label === t.label &&
              x.dueYear === t.dueYear &&
              (x.base !== t.base || x.unit !== t.unit || x.scope !== t.scope),
          ),
      )
      .slice(0, 12),
  };
}

type PolicyState = Pick<StrategyState, typeof policyKeys[number] | 'companyTargets'>;

function policyPatch(state: PolicyState, policy?: Policy) {
  const mvv: Parameters<StrategyState['setMVV']>[0] = {};
  const swot: Parameters<StrategyState['setSWOT']>[0] = {};
  const merged = mergePolicy(policy);
  for (const { key, text, kind, basis, requiresSourceReview } of merged.entries) {
    if (state[key]?.trim() || !text.trim() || requiresSourceReview || kind === '未開示' || kind === '要確認')
      continue;
    if (key === 'strength' || key === 'weakness')
      swot[key] = '【検討仮説】' + text + (basis ? '（根拠：' + basis + '）' : '');
    else mvv[key] = kind === '原文' ? text : '【' + kind + '】' + text;
  }
  const targets = merged.targets.filter((t) =>
    Number.isFinite(t.base) && t.source.trim() &&
    !state.companyTargets?.some((x) => x.label.replace(/^(連結|単体)/, '').replace(/^売上$/, '売上高') === t.label));
  return { mvv, swot, targets };
}

export function hasPolicyChanges(state: PolicyState, policy?: Policy) {
  const { mvv, swot, targets } = policyPatch(state, policy);
  return Object.keys(mvv).length > 0 || Object.keys(swot).length > 0 || targets.length > 0;
}

/** Approval and AutoPilot share this missing-only write. Never touches answers or strategic decisions. */
export function applyPolicy(state: StrategyState, policy?: Policy) {
  if (!policy) return false;
  const patch = policyPatch(state, policy);
  const { mvv, swot } = patch;
  const targets = [...(state.companyTargets ?? [])];
  for (const t of patch.targets) {
    if (targets.some((x) => x.label.replace(/^(連結|単体)/, '').replace(/^売上$/, '売上高') === t.label)) continue;
    targets.push({
      id: crypto.randomUUID(),
      label: t.label,
      dueYear: t.dueYear,
      unit: t.unit,
      base: t.base,
      linkedIssueIds: [],
      rationale: t.scope + '目標・' + t.source,
    });
  }
  if (Object.keys(mvv).length) state.setMVV(mvv);
  if (Object.keys(swot).length) state.setSWOT(swot);
  const added = targets.length > (state.companyTargets?.length ?? 0);
  if (added) state.setCompanyTargets(targets);
  return !!(Object.keys(mvv).length || Object.keys(swot).length || added);
}

export function fillDetails<T extends SegmentDetails>(before: T, details?: SegmentDetails): T {
  if (!details) return before;
  const patch: SegmentDetails = {};
  if (!before.summary?.trim() && details.summary?.trim()) patch.summary = details.summary;
  if (!before.keyCustomers?.length && details.keyCustomers?.length) patch.keyCustomers = details.keyCustomers;
  if (!before.mainProductsServices?.length && details.mainProductsServices?.length)
    patch.mainProductsServices = details.mainProductsServices;
  if (!before.expansionScope && details.expansionScope) patch.expansionScope = details.expansionScope;
  return Object.keys(patch).length ? { ...before, ...patch } : before;
}

export function enrichSegments(segments: BusinessSegment[], candidate: ApplicableCandidate) {
  return segments.map((segment) => {
    const key = segmentNameKey(segment.name);
    const hits = candidate.segments?.items.filter((i) => i.name && !i.requiresSourceReview && segmentNameKey(i.name) === key);
    return hits?.length === 1 && segments.filter((s) => segmentNameKey(s.name) === key).length === 1
      ? fillDetails(segment, {
        ...hits[0],
        summary: hits[0].summary && (hits[0].proposed || hits[0].summaryKind)
          ? `【${hits[0].proposed ? 'AI区分案' : 'AI要約'}】${hits[0].summary}`
          : hits[0].summary,
      })
      : segment;
  });
}
