import { classifyChunkSafety, screenKnowledgeChunks, screenKnowledgeDraft } from './safety';

describe('automatic company knowledge detail screening', () => {
  it('keeps normal Japanese business criteria, KPIs, and established aggregate facts', () => {
    expect(classifyChunkSafety({ heading: '重点施策とKPI', content: '中期売上目標を前年比10%成長とし、部門横断の連携を評価する。', survey: false })).toBe('safe');
    expect(classifyChunkSafety({ heading: '評価項目と配点', content: '顧客課題の把握を40点、連携行動を30点で評価する。', survey: false })).toBe('safe');
    expect(classifyChunkSafety({ heading: '設問別集計', content: 'Q1 平均4.12、肯定率84%。有効回答25件。', survey: true })).toBe('safe');
  });

  it('holds direct identifiers, individual sensitive facts, and raw survey responses', () => {
    expect(classifyChunkSafety({ heading: '連絡先', content: 'admin@example.test', survey: false })).toBe('held');
    expect(classifyChunkSafety({ heading: '回答', content: '回答1: 本人の病歴と家庭事情が記載された内容です。', survey: true })).toBe('held');
    expect(classifyChunkSafety({ heading: 'テーマ', content: '唯一の担当者の状況を特定できます。', survey: true })).toBe('held');
  });

  it('returns safe chunks only and never returns held text for persistence', () => {
    const result = screenKnowledgeChunks([
      { heading: 'KPI', content: '売上目標を10%成長とする。', sourceRef: 'p.2' },
      { heading: '個人情報', content: 'admin@example.test', sourceRef: 'p.3' },
      { heading: '根拠なし', content: '対象者全員が賛成した。' },
    ], false);
    expect(result).toMatchObject({ heldCount: 2, safe: [{ heading: 'KPI', content: '売上目標を10%成長とする。', sourceRef: 'p.2', autoSafetyStatus: 'safe' }] });
    expect(JSON.stringify(result)).not.toContain('admin@example.test');
  });

  it('filters a held detail copied into a summary and screens free input in survey aggregates', () => {
    const held = '回答者: 山田太郎さんの自由記述コメントが20文字以上の原文です';
    const metrics = { generalizedTopics: '部門連携の改善\n山田太郎さんの個別意見', excludedChunkKeys: [], metrics: {
      dataRowCount: 25,
      numericQuestions: [{ question: 'Q1', count: 25, mean: 4.1, scale: '1-5', scaleMin: 1, scaleMax: 5, distribution: {}, suggestedDirection: 'unknown', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null }],
      freeTextQuestions: [{ question: 'Q4', validAnswers: 25, withheld: false, unclassifiedCount: 1, themes: [{ theme: '部門連携の改善', count: 10, percentage: 40 }, { theme: '山田太郎さんの発言', count: 1, percentage: 4 }] }],
    } };
    const screened = screenKnowledgeDraft({ title: '社員アンケート', sourceLabel: '架空調査.csv', summary: `集計結果\n${held}`, surveyName: '社員アンケート', surveyQuestions: ['Q1', held], targetPopulation: '全社員', usageScope: '組織改善', knowledgeChunks: [{ heading: '自由記述', content: held, sourceRef: 'survey:free:0' }], surveyMetrics: metrics }, true);
    expect(screened.summary).toBe('集計結果');
    expect(screened.chunks.safe).toHaveLength(0);
    expect(screened.surveyMetrics?.generalizedTopics).toBe('部門連携の改善');
    expect(screened.surveyMetrics?.metrics.freeTextQuestions[0].themes).toEqual([{ theme: '部門連携の改善', count: 10, percentage: 40 }]);
    expect(screened.surveyQuestions).toEqual(['Q1']);
    expect(JSON.stringify(screened)).not.toContain('山田太郎');
    expect(screened.heldCount).toBeGreaterThanOrEqual(4);
  });

  it('re-screens administrator edits before returning details to storage', () => {
    const edited = screenKnowledgeDraft({ summary: '方針は継続します。\n社員番号: 12345678', knowledgeChunks: [{ heading: '目標', content: 'KPIを10%改善する', sourceRef: 'p.2' }] }, false);
    expect(edited.summary).toBe('方針は継続します。');
    expect(edited.chunks.safe).toHaveLength(1);
    expect(edited.heldCount).toBe(1);
  });
});
