import { z } from 'zod';

export const COMPANY_KNOWLEDGE_KINDS = [
  'action_guidelines',
  'evaluation_criteria',
  'survey_summary',
  'organization_assessment_summary',
  'internal_regulation',
  'other_internal_material',
] as const;
// Rows saved before 行動指針・バリュー remain readable; they are never created or retrieved as company knowledge.
export const LEGACY_COMPANY_KNOWLEDGE_KINDS = ['official_policy'] as const;
export type CompanyKnowledgeKind = (typeof COMPANY_KNOWLEDGE_KINDS)[number] | (typeof LEGACY_COMPANY_KNOWLEDGE_KINDS)[number];
export const COMPANY_KNOWLEDGE_ROLES = ['admin', 'manager', 'member'] as const;
export const COMPANY_WIDE_KINDS: ReadonlyArray<CompanyKnowledgeKind> = ['action_guidelines', 'evaluation_criteria', 'survey_summary'];
export function isLegacyCompanyKnowledgeKind(kind: CompanyKnowledgeKind): boolean {
  return (LEGACY_COMPANY_KNOWLEDGE_KINDS as ReadonlyArray<string>).includes(kind);
}
export function defaultCompanyKnowledgeAudience(kind: CompanyKnowledgeKind): Array<(typeof COMPANY_KNOWLEDGE_ROLES)[number]> {
  return COMPANY_WIDE_KINDS.includes(kind)
    ? ['admin', 'manager', 'member']
    : ['admin'];
}

const shortText = (max: number) => z.string().trim().min(1).max(max);
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = dateOnly.nullable().optional();
const targetList = z.array(shortText(100)).max(30).default([]);

const surveyMetricsSchema = z.object({
  dataRowCount: z.number().int().min(0).max(1000000),
  freeTextQuestions: z.array(z.object({ question: shortText(200), validAnswers: z.number().int().min(0), withheld: z.boolean(), unclassifiedCount: z.number().int().min(0), themes: z.array(z.object({ theme: shortText(100), count: z.number().int().min(0), percentage: z.number().min(0).max(10000) })).max(100) })).max(40),
  numericQuestions: z.array(z.object({ question: shortText(200), count: z.number().int().min(0), mean: z.number(), scale: z.string().max(100).nullable(), scaleMin: z.number().nullable(), scaleMax: z.number().nullable(), distribution: z.record(z.string(), z.number().int().min(0)), suggestedDirection: z.enum(['higher_positive', 'higher_negative', 'unknown']), direction: z.enum(['higher_positive', 'higher_negative', 'unknown']), directionConfirmed: z.boolean(), favorablePercentage: z.number().min(0).max(100).nullable(), unfavorablePercentage: z.number().min(0).max(100).nullable() })).max(40),
}).strict();

export const CompanyKnowledgeDraftSchema = z.object({
  companyId: z.string().uuid(),
  topicKey: shortText(80).regex(/^[a-z0-9][a-z0-9._-]*$/i),
  kind: z.enum(COMPANY_KNOWLEDGE_KINDS),
  title: shortText(200),
  summary: shortText(4000),
  versionNo: z.number().int().min(1).max(9999),
  effectiveFrom: optionalDate,
  effectiveUntil: optionalDate,
  expiresAt: z.string().datetime({ offset: true }),
  sourceLabel: shortText(250),
  audienceRoles: z.array(z.enum(COMPANY_KNOWLEDGE_ROLES)).min(1).max(3).optional(),
  sharingConfirmed: z.boolean().default(false),
  requestId: z.string().uuid().optional(),
  targetJobTitles: targetList,
  targetGrades: targetList,
  surveyName: z.string().trim().max(200).nullable().optional(),
  surveyPeriodFrom: optionalDate,
  surveyPeriodUntil: optionalDate,
  surveyQuestions: z.array(shortText(200)).max(40).nullable().optional(),
  targetPopulation: z.string().trim().max(300).nullable().optional(),
  populationCount: z.number().int().min(0).max(1000000).nullable().optional(),
  responseCount: z.number().int().min(0).max(1000000).nullable().optional(),
  usageScope: z.string().trim().max(500).nullable().optional(),
  aggregateConfirmed: z.boolean().optional(),
  parseStatus: z.enum(['complete', 'partial']).default('complete'),
  parseWarnings: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
  surveyMetrics: z.object({ metrics: surveyMetricsSchema, generalizedTopics: z.string().max(1200), excludedChunkKeys: z.array(z.string().max(160)).max(100) }).strict().nullable().optional(),
  itemId: z.string().uuid().optional(),
  expectedContentVersion: z.number().int().min(1).optional(),
  knowledgeChunksReviewed: z.boolean().default(false),
  knowledgeChunks: z.array(z.object({
    heading: shortText(200), content: shortText(4000), sourceRef: z.string().trim().max(160).default(''),
  }).strict()).max(100).optional(),
}).strict().superRefine((input, ctx) => {
  if ((input.itemId == null) !== (input.expectedContentVersion == null)) {
    ctx.addIssue({ code: 'custom', path: ['expectedContentVersion'], message: '下書き編集には対象IDと内容版番号が必要です。' });
  }
  if (input.effectiveFrom && input.effectiveUntil && input.effectiveUntil < input.effectiveFrom) {
    ctx.addIssue({ code: 'custom', path: ['effectiveUntil'], message: '適用終了日は開始日以降にしてください。' });
  }
  const audience = input.audienceRoles ?? defaultCompanyKnowledgeAudience(input.kind);
  if (!COMPANY_WIDE_KINDS.includes(input.kind) && audience.some((role) => role !== 'admin') && !input.sharingConfirmed) {
    ctx.addIssue({ code: 'custom', path: ['audienceRoles'], message: 'この資料種別を管理者以外に共有するには、共有範囲を明示的に確認してください。' });
  }
  if (input.kind === 'survey_summary' || input.kind === 'organization_assessment_summary') {
    if (input.populationCount != null && input.responseCount != null && input.responseCount > input.populationCount) {
      ctx.addIssue({ code: 'custom', path: ['responseCount'], message: '回答数は対象母数以下にしてください。' });
    }
    if (input.surveyPeriodUntil && input.surveyPeriodFrom && input.surveyPeriodUntil < input.surveyPeriodFrom) {
      ctx.addIssue({ code: 'custom', path: ['surveyPeriodUntil'], message: '調査終了日は開始日以降にしてください。' });
    }
    if (!input.surveyMetrics || (input.surveyMetrics.metrics.numericQuestions.length === 0 && input.surveyMetrics.metrics.freeTextQuestions.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['surveyMetrics'], message: '検索用のプログラム集計がありません。設問集計を確認してください。' });
    }
  }
}).transform((input) => ({ ...input, audienceRoles: input.audienceRoles ?? defaultCompanyKnowledgeAudience(input.kind) }));

export type CompanyKnowledgeDraft = z.infer<typeof CompanyKnowledgeDraftSchema>;

export type CompanyKnowledgeRow = {
  id: string;
  company_id: string;
  topic_key: string;
  kind: CompanyKnowledgeKind;
  title: string;
  summary: string;
  version_no: number;
  effective_from: string | null;
  effective_until: string | null;
  expires_at: string;
  source_label: string;
  audience_roles: string[];
  target_job_titles: string[];
  target_grades: string[];
  survey_name: string | null;
  survey_period_from: string | null;
  survey_period_until: string | null;
  survey_questions: string[] | null;
  target_population: string | null;
  population_count: number | null;
  response_count: number | null;
  usage_scope: string | null;
  survey_metrics?: { metrics: import('./surveyAnalytics').SurveyMetrics; generalizedTopics: string; excludedChunkKeys: string[] } | null;
  parse_status?: 'unknown' | 'complete' | 'partial';
  parse_warnings?: string[];
  approval_status: 'draft' | 'approved' | 'revoked';
  created_by: string;
  created_at: string;
  updated_at: string;
  approved_by: string | null;
  approved_at: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
  content_version?: number;
  knowledge_chunks?: Array<{ id: string; item_id: string; chunk_no: number; heading: string; content: string; source_ref: string; reviewed: boolean; auto_safety_status?: 'safe' | 'held' | 'pending' }>;
};
