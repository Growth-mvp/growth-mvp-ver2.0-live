import { classifyCompanyKnowledgeKind } from './classify';

describe('local company knowledge type classification', () => {
  it('detects policy, evaluation, and survey sources without a model call', () => {
    expect(classifyCompanyKnowledgeKind({ filename: '行動指針.docx', text: '当社の行動指針とバリュー', hasSurveyMetrics: false })).toEqual({ kind: 'action_guidelines' });
    expect(classifyCompanyKnowledgeKind({ filename: '方針.docx', text: '中期経営計画の重点方針', hasSurveyMetrics: false })).toEqual({
      kind: null, options: ['action_guidelines', 'evaluation_criteria', 'survey_summary', 'other_internal_material'],
    });
    expect(classifyCompanyKnowledgeKind({ filename: '制度.docx', text: '人事評価基準と等級制度', hasSurveyMetrics: false })).toEqual({ kind: 'evaluation_criteria' });
    expect(classifyCompanyKnowledgeKind({ filename: '回答.xlsx', text: '', hasSurveyMetrics: true })).toEqual({ kind: 'survey_summary' });
  });

  it('asks for a choice when the local signals are ambiguous', () => {
    expect(classifyCompanyKnowledgeKind({ filename: '資料.docx', text: '社内で共有する資料です', hasSurveyMetrics: false })).toEqual({
      kind: null, options: ['action_guidelines', 'evaluation_criteria', 'survey_summary', 'other_internal_material'],
    });
  });
});
