import type { CompanyKnowledgeKind } from './schema';

export type ImportKindDecision = { kind: CompanyKnowledgeKind } | { kind: null; options: CompanyKnowledgeKind[] };

/** Local-only classification. The filename and extracted text stay out of model input here. */
export function classifyCompanyKnowledgeKind(input: { filename: string; text: string; hasSurveyMetrics: boolean; confirmedKind?: CompanyKnowledgeKind }): ImportKindDecision {
  if (input.confirmedKind) return { kind: input.confirmedKind };
  const haystack = `${input.filename}\n${input.text.slice(0, 12_000)}`.normalize('NFKC').toLowerCase();
  const survey = input.hasSurveyMetrics || /アンケート|社員調査|意識調査|survey|poll|回答集計/u.test(haystack);
  const evaluation = /人事評価|評価基準|評価制度|等級制度|査定制度/u.test(haystack);
  const policy = /経営方針|経営理念|中期経営計画|経営計画|会社方針|行動指針/u.test(haystack);
  const selected = [survey && 'survey_summary', evaluation && 'evaluation_criteria', policy && 'official_policy'].filter(Boolean) as CompanyKnowledgeKind[];
  if (selected.length === 1) return { kind: selected[0] };
  if (selected.length > 1) return { kind: null, options: selected };
  if (/\.(csv|xlsx)$/iu.test(input.filename) && input.hasSurveyMetrics) return { kind: 'survey_summary' };
  return { kind: null, options: ['official_policy', 'evaluation_criteria', 'survey_summary', 'other_internal_material'] };
}
