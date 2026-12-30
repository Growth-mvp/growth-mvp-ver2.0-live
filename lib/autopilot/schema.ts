import { policySchema } from '@/lib/autofill/management';
import { PL_KEYS, BS_KEYS, SEGMENT_BS_KEYS } from '@/lib/autofill/filingCandidates';
import { z } from 'zod';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';

const shortText = z.string().trim().min(1).max(180);
const explanation = z.string().trim().min(1).max(900);
const optionalContext = z.string().max(2400);
const numberOrUnknown = z.number().finite().nullable();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const MAX_DEPARTMENTS = 8;
export const DEPARTMENT_QUESTIONS = [
  '全社戦略の中で、この部門はどのような役割を担うか',
  '既存の事業や仕事で、どのような貢献を強めるか',
  '将来に向けて、どのような新しい取り組みに挑むか',
  '何に人員や時間を配分し、どのような負担を引き受けるか',
  'どの部門と、何を、いつすり合わせるか',
  '優先度を下げる活動や、見直しを判断する条件は何か',
] as const;

const actualSchema = z.object({
  year: z.number().int(),
  revenueMJPY: numberOrUnknown,
  operatingIncomeMJPY: numberOrUnknown,
});

const filingSource = z.object({
  kind: z.literal('EDINET'),
  docId: z.string().regex(/^S[0-9A-Z]{7}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export const officialUrlSchema = z.string().trim().max(2048).url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/iu.test(url.hostname) && !/\.(?:localhost|local|internal|test)$/iu.test(url.hostname);
  } catch { return false; }
});
const webSource = z.object({
  kind: z.literal('WEB'),
  url: z.string().max(2048).url().refine((url) => url.startsWith('https://')),
});

const yen = z.number().int().safe();
const fiscalYear = z.number().int().min(1900).max(2200);

function moneyFields<K extends string>(keys: readonly K[]) {
  const optional = yen.optional();
  return Object.fromEntries(keys.map(k => [k, optional])) as Record<K, typeof optional>;
}

export const stage1InputsSchema = z.object({
  policy:policySchema.optional(),
  ticker: z.string().regex(/^[0-9A-Z]{4}$/).optional(),
  fiscalYearEnd: z.string().regex(/^(?:[1-9]|1[0-2])$/).optional(),
  isListed: z.literal(true).optional(),
  industry: shortText.optional(),
  location: shortText.optional(),
  employees: z.number().int().positive().safe().optional(),
  segmentNames: z.array(shortText).max(24).optional(),
  segmentActuals: z.array(z.object({
    name: shortText,
    summary: z.string().trim().min(1).max(240).optional(),
    mainProductsServices: z.array(shortText).max(12).optional(),
    keyCustomers: z.array(shortText).max(3).optional(),
    expansionScope: z.enum(['domestic','overseas','both']).optional(),
    rows: z.array(z.object({
      year: fiscalYear, ...moneyFields(PL_KEYS), ...moneyFields(SEGMENT_BS_KEYS),
    })).max(5),
  })).max(24).optional(),
  pl: z.array(z.object({ year: fiscalYear, ...moneyFields(PL_KEYS) })).max(5).optional(),
  bs: z.array(z.object({ year: fiscalYear, ...moneyFields(BS_KEYS) })).max(5).optional(),
});

export const publicDataSchema = z.object({
  companyName: shortText,
  business: z.object({
    text: optionalContext.min(1),
    source: z.discriminatedUnion('kind', [filingSource, webSource, z.object({ kind: z.literal('DOCUMENT'), fileName: shortText })]),
  }).nullable(),
  financials: z.object({
    source: filingSource,
    actuals: z.array(actualSchema).min(1).max(5),
  }).nullable(),
  reportableSegments: z.object({ source: filingSource, names: z.array(shortText).min(1).max(24) }).optional(),
  notices: z.array(shortText).max(4),
});

export const stage1IssueSchema = z.object({
  title: shortText,
  description: optionalContext.min(1),
  scope: z.enum(['company', 'business']),
  linkedMetrics: z.array(shortText).max(12),
  segmentName: shortText.optional(),
});

export const snapshotSchema = z.object({
  stage1Inputs: stage1InputsSchema.optional(),
  needsPolicy: z.boolean().optional(),
  needsFinanceData: z.boolean().optional(),
  needsSegmentData: z.boolean().optional(),
  stage1Blockers: z.array(z.string().max(260)).max(75).optional(),
  suggestedFinancialIssue: stage1IssueSchema.optional(),
  registeredSegmentActuals: z.array(z.object({
    name: shortText, summary: optionalContext, year: fiscalYear,
    revenueMJPY: numberOrUnknown, operatingIncomeMJPY: numberOrUnknown, totalAssetsMJPY: numberOrUnknown,
  })).max(24).optional(),
  baseRevision: z.number().int().optional(),
  companyName: shortText,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  asOfMonth: month,
  industry: optionalContext,
  business: optionalContext,
  customerSegment: optionalContext,
  segments: z.array(shortText).max(24),
  principles: z.object({ thought:optionalContext.optional(), mission: optionalContext, vision: optionalContext, values: optionalContext, ceoIntent: optionalContext }),
  targets: z.array(z.object({ label: shortText, value: z.number().finite(), unit: shortText, year: z.number().int().nullable() })).max(20),
  departments: z.array(z.object({
    id: shortText, name: shortText,
    basis: z.enum(['registered', 'proposed']),
    mission: optionalContext,
    existingProjects: z.array(shortText).max(20),
  })).min(1).max(MAX_DEPARTMENTS),
  actuals: z.array(actualSchema).max(10),
  publicData: publicDataSchema.optional(),
  indicators: z.object({
    operatingMarginPct: numberOrUnknown,
    revenueCagrPct: numberOrUnknown,
    roicPct: numberOrUnknown,
  }),
  registeredIssues: z.array(stage1IssueSchema).max(20),
  missing: z.array(shortText).max(12),
});

const midtermText = z.string().trim().min(1).max(1200);
const midtermList = z.array(midtermText).min(1).max(8);

export const midtermDraftSchema = z.object({
  midtermConcept: midtermText.optional(),
  targetVisionForMidterm: midtermText,
  priorityStrategicThemes: midtermList,
  growthStrategy: midtermText.optional(),
  profitImprovementStrategy: midtermText.optional(),
  portfolioPolicy: midtermText.optional(),
  companyWideDecisionCriteria: midtermList,
  deploymentPrinciplesForUnits: midtermList,
  managementMeetingIssues: midtermList.optional(),
  strategicCore: z.object({
    customerValue: midtermText.optional(), primaryShift: midtermText.optional(),
    concreteDomains: midtermList.optional(), coreCapabilities: midtermList.optional(),
    portfolioShift: midtermText.optional(), behaviorChange: midtermText.optional(), nonNegotiableThemes: midtermList.optional(),
  }).optional(),
});

export const stage2InputProposalSchema = z.object({
  ceoIntent: explanation,
  thought: explanation,
  mission: explanation,
  vision: explanation,
  value: explanation,
  strength: explanation,
  weakness: explanation,
  opportunity: explanation,
  threat: explanation,
  answers: z.array(z.object({ id: shortText, answer: explanation })).length(STAGE2_QUESTIONS_12.length)
    .refine((answers) => answers.every((answer, i) => answer.id === STAGE2_QUESTIONS_12[i].id)),
});

export const stage2Schema = z.object({
  strategy: explanation,
  priorities: z.array(z.object({ title: shortText, reason: explanation, evidence: explanation, uncertainty: explanation })).min(1).max(4),
  swot: z.object({ strengths: explanation, weaknesses: explanation, opportunities: explanation, threats: explanation }),
  answers: z.array(z.object({ id: shortText, answer: explanation })).length(STAGE2_QUESTIONS_12.length),
}).superRefine(({ answers }, ctx) => {
  STAGE2_QUESTIONS_12.forEach((question, index) => {
    if (answers[index]?.id !== question.id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers', index, 'id'], message: 'Unexpected question ID or order' });
    }
  });
});

export const stage3Schema = z.object({
  departments: z.array(z.object({
    departmentId: shortText,
    role: explanation,
    answers: z.array(explanation).length(DEPARTMENT_QUESTIONS.length),
    project: z.object({
      title: shortText,
      priorityIndex: z.number().int().min(0).max(3),
      rationale: explanation,
      kpi: shortText,
    }),
  })).min(1).max(MAX_DEPARTMENTS),
  coordination: z.array(z.object({
    departmentIds: z.array(shortText).min(2).max(MAX_DEPARTMENTS),
    decision: explanation,
  })).max(8),
});

const financeEstimate = z.object({
  amountMJPY: numberOrUnknown,
  basis: explanation,
  period: z.string().trim().max(180),
}).refine(({ amountMJPY, period }) => amountMJPY === null || period !== '', {
  message: 'A financial estimate requires an applicable period',
});

export const stage4Schema = z.object({
  objective: explanation,
  kpi: z.object({ label: shortText, target: numberOrUnknown, unit: shortText, due: month, basis: explanation }),
  actions: z.array(z.object({ title: shortText, due: month })).min(2).max(5),
  finance: z.object({
    revenueIncrease: financeEstimate,
    costSavings: financeEstimate,
    capex: financeEstimate,
    opex: financeEstimate,
  }),
  confirmationItems: z.array(explanation).min(1).max(6),
});

export type Stage1Inputs = z.infer<typeof stage1InputsSchema>;
export type PublicData = z.infer<typeof publicDataSchema>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type StrategyDraft = z.infer<typeof stage2Schema>;
export type DepartmentDraft = z.infer<typeof stage3Schema>;
export type ExecutionDraft = z.infer<typeof stage4Schema>;

export function departmentsMatch(
  draft: DepartmentDraft,
  snapshot: Snapshot,
  strategy: StrategyDraft,
): boolean {
  const ids = new Set(snapshot.departments.map(({ id }) => id));
  const planned = new Set(draft.departments.map(({ departmentId }) => departmentId));
  return draft.departments.length === ids.size && planned.size === ids.size &&
    draft.departments.every(({ departmentId, project }) => ids.has(departmentId) && project.priorityIndex < strategy.priorities.length) &&
    draft.coordination.every(({ departmentIds }) => new Set(departmentIds).size === departmentIds.length &&
      departmentIds.every((id) => ids.has(id)));
}

export function executionMatches(draft: ExecutionDraft, kpi: string, asOfMonth: string): boolean {
  return draft.kpi.label === kpi && draft.kpi.due >= asOfMonth &&
    draft.actions.every(({ due }) => due >= asOfMonth && due <= draft.kpi.due) &&
    Object.values(draft.finance).every(({ amountMJPY }) => amountMJPY === null || amountMJPY >= 0);
}

const scope = z.object({ companyId: z.string().uuid(), strategyId: z.string().uuid() });
const continuation = scope.extend({ revision: snapshotSchema.shape.revision, asOfMonth: month, publicData: publicDataSchema.optional() });

export const requestSchema = z.discriminatedUnion('step', [
  scope.extend({ step: z.literal('stage1'), checkOnly: z.boolean().optional(), officialUrl: officialUrlSchema.optional() }),
  continuation.extend({ step: z.literal('stage2-inputs') }),
  scope.extend({ step: z.literal('stage2-midterm'), expectedRevision: z.number().int() }),
  continuation.extend({ step: z.literal('stage2') }),
  continuation.extend({ step: z.literal('stage3'), strategy: stage2Schema }),
  continuation.extend({
    step: z.literal('stage4'),
    strategy: stage2Schema,
    departments: stage3Schema,
    departmentId: shortText,
  }),
]);

export const checkpointSchema = z.object({
  snapshot: snapshotSchema,
  strategy: stage2Schema.optional(),
  departments: stage3Schema.optional(),
  plans: z.array(z.object({ projectId: shortText, plan: stage4Schema })).max(MAX_DEPARTMENTS),
}).superRefine((checkpoint, ctx) => {
  const { snapshot, strategy, departments, plans } = checkpoint;
  if (snapshot.stage1Blockers?.length && (strategy || departments || plans.length)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'STAGE1 inputs are incomplete' });
  }
  const projects = new Map(departments?.departments.map(({ departmentId, project }) => [projectId(departmentId), project]));
  if ((departments && (!strategy || !departmentsMatch(departments, snapshot, strategy))) ||
      new Set(plans.map((plan) => plan.projectId)).size !== plans.length ||
      plans.some(({ projectId: id, plan }) => !executionMatches(plan, projects.get(id)?.kpi ?? '', snapshot.asOfMonth))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Inconsistent checkpoint' });
  }
});

export type Checkpoint = z.infer<typeof checkpointSchema>;

/** One proposed project per department in this release. Its ID is local to a draft. */
export function projectId(departmentId: string): string {
  return `ap:${departmentId}:1`;
}

export function effectiveBusiness(snapshot: Snapshot): string {
  return snapshot.business || snapshot.publicData?.business?.text || '';
}

export function effectiveActuals(snapshot: Snapshot): Snapshot['actuals'] {
  return snapshot.actuals.length ? snapshot.actuals : snapshot.publicData?.financials?.actuals ?? [];
}

export function hasBusinessOrFinancialContext(snapshot: Snapshot): boolean {
  return !!effectiveBusiness(snapshot) || snapshot.segments.length > 0 || effectiveActuals(snapshot).length > 0;
}

export function publicFinanceIndicators(actuals: Snapshot['actuals']): Snapshot['indicators'] {
  if (!actuals.length) return { operatingMarginPct: null, revenueCagrPct: null, roicPct: null };
  const [latest, ...prior] = [...actuals].sort((a, b) => b.year - a.year);
  const oldest = prior.findLast(({ revenueMJPY }) => revenueMJPY !== null && revenueMJPY > 0);
  const revenue = latest.revenueMJPY;
  const operatingMarginPct = revenue !== null && revenue > 0 && latest.operatingIncomeMJPY !== null
    ? 100 * latest.operatingIncomeMJPY / revenue : null;
  const revenueCagrPct = revenue !== null && revenue > 0 && oldest?.revenueMJPY && latest.year > oldest.year
    ? 100 * ((revenue / oldest.revenueMJPY) ** (1 / (latest.year - oldest.year)) - 1) : null;
  return { operatingMarginPct, revenueCagrPct, roicPct: null };
}
