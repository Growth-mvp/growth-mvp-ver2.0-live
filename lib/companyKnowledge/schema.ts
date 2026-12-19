import { z } from 'zod';

export const COMPANY_KNOWLEDGE_KINDS = [
  'official_policy',
  'evaluation_criteria',
  'survey_summary',
  'organization_assessment_summary',
  'internal_regulation',
  'other_internal_material',
] as const;
export type CompanyKnowledgeKind = (typeof COMPANY_KNOWLEDGE_KINDS)[number];
export const COMPANY_KNOWLEDGE_ROLES = ['admin', 'manager', 'member'] as const;

const shortText = (max: number) => z.string().trim().min(1).max(max);
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = dateOnly.nullable().optional();
const targetList = z.array(shortText(100)).max(30).default([]);

const sensitiveContent = /(\b\d{2,4}[- ]?\d{2,4}[- ]?\d{3,4}\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,6}(?:さん|氏|様)|給与|賃金|賞与|年収|月給|時給|社員番号|個人別査定|個人の査定|個別評価結果)/iu;
const rawSurveyAnswer = /(?:回答|自由記述|コメント|社員の声|回答例)\s*[0-9０-９A-Za-z]*\s*[：:]\s*\S.{8,}|[「“"][^」”"]{20,}[」”"]/u;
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
  summary: shortText(4000).refine((value) => !sensitiveContent.test(value), '個人の査定・給与情報や個人連絡先は登録できません。'),
  versionNo: z.number().int().min(1).max(9999),
  effectiveFrom: dateOnly,
  effectiveUntil: optionalDate,
  expiresAt: z.string().datetime({ offset: true }),
  sourceLabel: shortText(250),
  audienceRoles: z.array(z.enum(COMPANY_KNOWLEDGE_ROLES)).min(1).max(3),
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
  surveyMetrics: z.object({ metrics: surveyMetricsSchema, generalizedTopics: z.string().max(1200), excludedChunkKeys: z.array(z.string().max(160)).max(100) }).strict().nullable().optional(),
  itemId: z.string().uuid().optional(),
  expectedContentVersion: z.number().int().min(1).optional(),
  knowledgeChunksReviewed: z.boolean().default(false),
  knowledgeChunks: z.array(z.object({
    heading: shortText(200), content: shortText(4000).refine((value) => !sensitiveContent.test(value), '個人情報・連絡先・個人評価を含む詳細情報は登録できません。'), sourceRef: z.string().trim().max(160).default(''),
  }).strict()).max(100).optional(),
}).strict().superRefine((input, ctx) => {
  if ((input.itemId == null) !== (input.expectedContentVersion == null)) {
    ctx.addIssue({ code: 'custom', path: ['expectedContentVersion'], message: '下書き編集には対象IDと内容版番号が必要です。' });
  }
  if (input.effectiveUntil && input.effectiveUntil < input.effectiveFrom) {
    ctx.addIssue({ code: 'custom', path: ['effectiveUntil'], message: '適用終了日は開始日以降にしてください。' });
  }
  if (input.kind === 'evaluation_criteria' && input.targetJobTitles.length === 0 && input.targetGrades.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['targetJobTitles'], message: '人事評価基準には対象職種または等級が必要です。' });
  }
  if ((input.kind === 'survey_summary' || input.kind === 'organization_assessment_summary') && input.knowledgeChunks?.some((chunk) => rawSurveyAnswer.test(chunk.content))) {
    ctx.addIssue({ code: 'custom', path: ['knowledgeChunks'], message: 'アンケート回答原文の可能性がある詳細情報は登録できません。集計済みの表現に直してください。' });
  }
  if (input.kind === 'survey_summary' || input.kind === 'organization_assessment_summary') {
    const required: Array<keyof typeof input> = [
      'surveyName', 'surveyPeriodFrom', 'surveyQuestions', 'targetPopulation', 'populationCount', 'responseCount', 'usageScope', 'aggregateConfirmed',
    ];
    for (const key of required) {
      if (input[key] === null || input[key] === undefined || input[key] === '') {
        ctx.addIssue({ code: 'custom', path: [key], message: '調査の概要・対象・母数・利用範囲を入力してください。' });
      }
    }
    if (input.aggregateConfirmed !== true) {
      ctx.addIssue({ code: 'custom', path: ['aggregateConfirmed'], message: '回答原文・回答者名簿・個人識別情報を含まないことを確認してください。' });
    }
    if (input.populationCount != null && input.responseCount != null && input.responseCount > input.populationCount) {
      ctx.addIssue({ code: 'custom', path: ['responseCount'], message: '回答数は対象母数以下にしてください。' });
    }
    if (input.surveyPeriodUntil && input.surveyPeriodFrom && input.surveyPeriodUntil < input.surveyPeriodFrom) {
      ctx.addIssue({ code: 'custom', path: ['surveyPeriodUntil'], message: '調査終了日は開始日以降にしてください。' });
    }
    if (input.surveyQuestions && input.surveyQuestions.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['surveyQuestions'], message: '設問を1件以上確認してください。' });
    }
  }
});

export type CompanyKnowledgeDraft = z.infer<typeof CompanyKnowledgeDraftSchema>;

export type CompanyKnowledgeRow = {
  id: string;
  company_id: string;
  topic_key: string;
  kind: CompanyKnowledgeKind;
  title: string;
  summary: string;
  version_no: number;
  effective_from: string;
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
  approval_status: 'draft' | 'approved' | 'revoked';
  created_by: string;
  created_at: string;
  updated_at: string;
  approved_by: string | null;
  approved_at: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
  content_version?: number;
  knowledge_chunks?: Array<{ id: string; item_id: string; chunk_no: number; heading: string; content: string; source_ref: string; reviewed: boolean }>;
};
