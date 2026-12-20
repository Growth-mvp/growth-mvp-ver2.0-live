import { redactStrategyForMember } from './memberVisibility';

const strategy = {
  id: 's1',
  companyName: '株式会社サンプル工房（架空）',
  revenue: '12億円',
  strength: '加工技術',
  mission: '地域の困りごとを技術で解決する',
  vision: '3年で提案型の事業へ移る',
  value: '顧客課題を先に確認する',
  finalStory: [{ title: '下書き', body: '未確定の内容' }],
  finalStoryFinal: [{ title: '確定', body: '確定した内容' }],
  answers2: [{ id: 'ch0-q1', answer: '経営者の回答原文' }],
  financeSummary: [{ year: 2025, revenue: 1150 }],
  financePL: [{ year: 2025 }],
  valueAnalysis: { score: 1 },
  stage3_strategy_bridge: { draft: true },
  departments: [],
};

describe('redactStrategyForMember', () => {
  it('keeps only the company name and the employee-facing department data', () => {
    const r = redactStrategyForMember(strategy) as Record<string, unknown>;
    expect(r.companyName).toBe(strategy.companyName);
    expect(r.departments).toEqual([]);
  });

  it('removes values, the confirmed story, drafts, raw answers, financial detail and stage 3 working state', () => {
    const r = redactStrategyForMember(strategy) as Record<string, unknown>;
    for (const key of ['mission', 'vision', 'value', 'revenue', 'strength', 'finalStory', 'finalStoryFinal', 'answers2', 'financeSummary', 'financePL', 'valueAnalysis', 'stage3_strategy_bridge']) {
      expect(r).not.toHaveProperty(key);
    }
  });

  it('marks the copy as member-visible', () => {
    expect((redactStrategyForMember(strategy) as Record<string, unknown>).visibility).toBe('member');
  });

  it('does not mutate the source strategy object', () => {
    redactStrategyForMember(strategy);
    expect(strategy.finalStory).toHaveLength(1);
    expect(strategy.answers2).toHaveLength(1);
    expect(strategy.mission).toBeDefined();
  });
});
