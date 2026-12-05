import { parseStage5FinanceActualIntent, requestStage5FinanceActual } from './stage5FinanceActual';

const project = {
  id: 'p1', title: '配送改善', financeEffect: { confirmed: true, sourceNote: '見積', source: 'USER_INPUT', kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000, amountBasis: 'ANNUAL', startYm: '2026-04' },
  executionHumanInvestments: [],
  financeActuals: [{ itemKey: 'EFFECT:COST_REDUCTION', ym: '2026-11', amountYen: 100_000, recordedAt: 'old', createdAt: 'old' }],
};
const departments = [{ name: '営業', projects: [project] }];

describe('STAGE5 財務実績の明示指示', () => {
  it('年月と金額単位がある登録指示だけを読む', () => {
    expect(parseStage5FinanceActualIntent('「配送改善」の「費用削減」の2026年11月財務実績を120万円で登録して'))
      .toEqual({ year: 2026, month: 11, amountYen: 1_200_000 });
    expect(parseStage5FinanceActualIntent('「配送改善」の2026年11月財務実績はいくらが妥当ですか？')).toBeNull();
    expect(parseStage5FinanceActualIntent('「配送改善」の2026年13月財務実績を120万円で登録して')).toBeNull();
    expect(parseStage5FinanceActualIntent('「配送改善」の2026年11月財務実績を120万円と80万円で登録して')).toBeNull();
  });

  it('項目を正確に特定し、変更前の記録を提案へ含める', () => {
    const out = requestStage5FinanceActual({
      text: '「配送改善」の「費用削減」の2026年11月財務実績を120万円で登録して',
      intent: { year: 2026, month: 11, amountYen: 1_200_000 }, companyId: 'c1', strategyId: 's1',
      departments, selectedProjectId: null, contextTitle: null,
    });
    expect(out).toMatchObject({
      kind: 'proposal', proposal: { projectId: 'p1', itemKey: 'EFFECT:COST_REDUCTION', itemLabel: '費用削減',
        ym: '2026-11', amountYen: 1_200_000, beforeAmountYen: 100_000 },
    });
  });
});
