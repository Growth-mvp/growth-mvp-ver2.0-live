import type { CompanyKnowledgeKind } from './schema';

export type ImportKindDecision = { kind: CompanyKnowledgeKind } | { kind: null; options: CompanyKnowledgeKind[] };

/** Local-only classification. The filename and extracted text stay out of model input here. */
export function classifyCompanyKnowledgeKind(input: { filename: string; text: string; hasSurveyMetrics: boolean; confirmedKind?: CompanyKnowledgeKind }): ImportKindDecision {
  if (input.confirmedKind) return { kind: input.confirmedKind };
  const haystack = `${input.filename}\n${input.text.slice(0, 12_000)}`.normalize('NFKC').toLowerCase();
  const survey = input.hasSurveyMetrics || /アンケート|社員調査|意識調査|survey|poll|回答集計/u.test(haystack);
  const evaluation = /人事評価|評価基準|評価制度|等級制度|査定制度/u.test(haystack);
  // 経営方針・中期経営計画は行動指針として扱わない（既存資料の自動変換を避ける）。
  const guidelines = /行動指針|行動規範|行動基準|バリュー|行動原則|価値観/u.test(haystack);
  const selected = [survey && 'survey_summary', evaluation && 'evaluation_criteria', guidelines && 'action_guidelines'].filter(Boolean) as CompanyKnowledgeKind[];
  if (selected.length === 1) return { kind: selected[0] };
  if (selected.length > 1) return { kind: null, options: selected };
  if (/\.(csv|xlsx)$/iu.test(input.filename) && input.hasSurveyMetrics) return { kind: 'survey_summary' };
  return { kind: null, options: ['action_guidelines', 'evaluation_criteria', 'survey_summary', 'other_internal_material'] };
}
