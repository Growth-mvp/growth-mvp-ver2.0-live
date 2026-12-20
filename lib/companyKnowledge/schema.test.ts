import { CompanyKnowledgeDraftSchema, defaultCompanyKnowledgeAudience } from './schema';

const base = {
  companyId: '11111111-1111-4111-8111-111111111111', topicKey: 'evaluation.sales', kind: 'evaluation_criteria',
  title: '営業職G3基準', summary: '顧客課題の把握を評価する。', versionNo: 1, effectiveFrom: '2026-01-01',
  effectiveUntil: null, expiresAt: '2027-01-01T00:00:00.000Z', sourceLabel: '架空会社 人事規程 v1',
  audienceRoles: ['manager'], targetJobTitles: ['営業部長'], targetGrades: ['G3'],
};

describe('CompanyKnowledgeDraftSchema', () => {
  it('defaults shared source kinds to all employees and private material to admins', () => {
    expect(defaultCompanyKnowledgeAudience('official_policy')).toEqual(['admin', 'manager', 'member']);
    expect(defaultCompanyKnowledgeAudience('evaluation_criteria')).toEqual(['admin', 'manager', 'member']);
    expect(defaultCompanyKnowledgeAudience('survey_summary')).toEqual(['admin', 'manager', 'member']);
    expect(defaultCompanyKnowledgeAudience('other_internal_material')).toEqual(['admin']);
    const { audienceRoles: _ignored, ...withoutAudience } = base;
    expect(CompanyKnowledgeDraftSchema.parse(withoutAudience).audienceRoles).toEqual(['admin', 'manager', 'member']);
  });
  it('accepts optional targets and effective dates without individual appraisal or salary fields', () => {
    expect(CompanyKnowledgeDraftSchema.safeParse(base).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...base, summary: '田中さんの個人別査定は給与を月給30万円にする。' }).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...base, kind: 'evaluation_criteria', targetJobTitles: [], targetGrades: [], audienceRoles: ['admin', 'manager', 'member'], effectiveFrom: null }).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...base, kind: 'evaluation_criteria', targetJobTitles: [], targetGrades: [], audienceRoles: ['admin'], effectiveFrom: null }).success).toBe(true);
  });

  it('allows unknown survey metadata but never raw response fields or inconsistent known counts', () => {
    const survey = {
      ...base, kind: 'survey_summary', targetJobTitles: [], targetGrades: [], title: '職場意識調査',
      surveyName: '2026年職場意識調査', surveyPeriodFrom: '2026-03-01', surveyQuestions: ['連携に満足していますか'],
      targetPopulation: '全社', populationCount: 100, responseCount: 72, usageScope: '全社傾向把握',
      surveyMetrics: { metrics: { dataRowCount: 72, numericQuestions: [{ question: '満足度', count: 72, mean: 3.6, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 1 }, suggestedDirection: 'unknown', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null }], freeTextQuestions: [] }, generalizedTopics: '', excludedChunkKeys: [] },
      aggregateConfirmed: true,
    };
    expect(CompanyKnowledgeDraftSchema.safeParse(survey).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, aggregateConfirmed: false }).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, surveyName: null, surveyPeriodFrom: null, surveyQuestions: [], targetPopulation: null, populationCount: null, responseCount: null, usageScope: null, aggregateConfirmed: false }).success).toBe(true);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, surveyMetrics: undefined }).success).toBe(false);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, respondentNames: ['架空の氏名'] }).success).toBe(false);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, populationCount: 20, responseCount: 21 }).success).toBe(false);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...survey, summary: '個別回答: 090-1234-5678' }).success).toBe(true);
  });
});

describe('company knowledge audience defaults and sharing confirmation', () => {
  const internal = { ...base, kind: 'internal_regulation', targetJobTitles: [], targetGrades: [], effectiveFrom: null };

  it('uses the per-kind default audience when none is sent', () => {
    const { audienceRoles: _ignored, ...withoutAudience } = internal;
    expect(CompanyKnowledgeDraftSchema.parse(withoutAudience).audienceRoles).toEqual(['admin']);
  });

  it('rejects widening a non-shared kind to employees without explicit confirmation', () => {
    const result = CompanyKnowledgeDraftSchema.safeParse({ ...internal, audienceRoles: ['admin', 'manager', 'member'] });
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))).toContain('audienceRoles');
  });

  it('accepts the widened audience only when the administrator confirmed it', () => {
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...internal, audienceRoles: ['admin', 'manager', 'member'], sharingConfirmed: true }).success).toBe(true);
  });

  it('keeps company-wide kinds open to employees without an extra confirmation', () => {
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...base, kind: 'official_policy', targetJobTitles: [], targetGrades: [], audienceRoles: ['admin', 'manager', 'member'], effectiveFrom: null }).success).toBe(true);
  });

  it('rejects malformed save request ids', () => {
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...internal, requestId: 'not-a-uuid' }).success).toBe(false);
    expect(CompanyKnowledgeDraftSchema.safeParse({ ...internal, audienceRoles: ['admin'], requestId: '9b7f6f1e-2d7a-4c2b-9a3e-5d6f7a8b9c0d' }).success).toBe(true);
  });
});
