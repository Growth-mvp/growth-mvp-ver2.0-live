import { classifyChunkSafety, screenKnowledgeChunks } from './safety';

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
});
