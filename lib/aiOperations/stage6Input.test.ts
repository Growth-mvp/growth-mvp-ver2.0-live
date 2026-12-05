import { parseStage6Input, stage6DisplayValue, stage6RawValue } from './stage6Input';

describe('STAGE6の試算条件入力', () => {
  it('売上・営業利益の目標値を円へ換算する', () => {
    expect(parseStage6Input('STAGE6の目標売上を1億2,000万円に設定して')).toEqual({
      field: 'targetRevenueYen', value: 120_000_000, label: '目標売上',
    });
    expect(parseStage6Input('試算の目標営業利益を800万円に設定して')).toEqual({
      field: 'targetOperatingIncomeYen', value: 8_000_000, label: '目標営業利益',
    });
  });

  it('目標年度を読み、通常相談やSTAGE6を明示しない依頼は操作にしない', () => {
    expect(parseStage6Input('試算の目標年度を2030年度に設定して')).toEqual({
      field: 'targetYear', value: 2030, label: '目標年度',
    });
    expect(parseStage6Input('STAGE6の目標売上はいくらがよいですか？')).toBeNull();
    expect(parseStage6Input('売上目標を1億円に設定して')).toBeNull();
  });

  it('現在値を安全に読み、未設定を混同しない', () => {
    const csv = { financePlanAssumptions: { companyId: 'c1', cashFlow: { targetYear: 2030, targetRevenueYen: 120_000_000 } } };
    expect(stage6RawValue(csv, 'targetRevenueYen', 'c1')).toBe(120_000_000);
    expect(stage6RawValue(csv, 'targetRevenueYen', 'c2')).toBeNull();
    expect(stage6RawValue({}, 'targetRevenueYen')).toBeNull();
    expect(stage6DisplayValue('targetRevenueYen', null)).toBe('未設定');
    expect(stage6DisplayValue('targetYear', 2030)).toBe('2030年度');
  });
});
