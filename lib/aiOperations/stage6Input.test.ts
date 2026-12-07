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

  it.each([
    ['STAGE6の税率を30%に設定して', 'taxRate', 0.3],
    ['試算の売上債権比率を12%に変更して', 'arRatio', 0.12],
    ['STAGE6の棚卸資産比率を8.5%にして', 'inventoryRatio', 0.085],
    ['試算の仕入債務比率を15%に設定して', 'apRatio', 0.15],
    ['STAGE6の最低必要現預金を500万円に設定して', 'minCashYen', 5_000_000],
    ['試算の減価償却費を1200万円に変更して', 'depreciationYen', 12_000_000],
  ] as const)('%s', (text, field, value) => {
    expect(parseStage6Input(text)).toMatchObject({ field, value });
  });

  it('年度と指標を明示した既存事業シナリオの増減を読む', () => {
    expect(parseStage6Input('STAGE6の2027年度の既存事業の売上増減を▲500万円に設定して')).toEqual({
      field: 'scenarioRevenueYen', year: 2027, value: -5_000_000, label: '2027年度の既存事業の売上増減',
    });
    expect(parseStage6Input('試算の2028年度の営業利益増減を1,200万円に変更して')).toEqual({
      field: 'scenarioOperatingIncomeYen', year: 2028, value: 12_000_000, label: '2028年度の既存事業の営業利益増減',
    });
    expect(parseStage6Input('STAGE6の売上増減を500万円に設定して')).toBeNull();
  });

  it('現在値を安全に読み、未設定を混同しない', () => {
    const csv = { financePlanAssumptions: { companyId: 'c1', cashFlow: { targetYear: 2030, targetRevenueYen: 120_000_000, baseScenario: { 2027: { revenueYen: -5_000_000, operatingIncomeYen: null } } } } };
    expect(stage6RawValue(csv, 'targetRevenueYen', 'c1')).toBe(120_000_000);
    expect(stage6RawValue(csv, 'scenarioRevenueYen', 'c1', 2027)).toBe(-5_000_000);
    expect(stage6RawValue(csv, 'scenarioOperatingIncomeYen', 'c1', 2027)).toBeNull();
    expect(stage6RawValue(csv, 'targetRevenueYen', 'c2')).toBeNull();
    expect(stage6RawValue({}, 'targetRevenueYen')).toBeNull();
    expect(stage6DisplayValue('targetRevenueYen', null)).toBe('未設定');
    expect(stage6DisplayValue('targetYear', 2030)).toBe('2030年度');
    expect(stage6DisplayValue('scenarioRevenueYen', -5_000_000)).toBe('▲5,000,000円（直近実績からの増減）');
  });
});

describe('借入条件の明示指示', () => {
  const csv = { financePlanAssumptions: { companyId: 'c1', newLoans: [{ id: 'loan-1', name: '設備借入', annualRate: 0.01, amountYen: 1000000 }], existingLoans: [{ id: 'old-1', name: '既存A', balanceYen: 300000 }] } };
  it('保存済み借入を名前で一意に指定し、金利と期間を読む', () => {
    const op = parseStage6Input('STAGE6の新規借入「設備借入」の金利を2%に設定して', csv)!;
    expect(op).toMatchObject({ field: 'loan:new:loan-1:annualRate', value: 0.02 });
    expect(stage6RawValue(csv, op.field, 'c1')).toBe(0.01);
    expect(stage6RawValue(csv, op.field, 'other')).toBeNull();
    expect(parseStage6Input('試算の新規借入「設備借入」の返済期間を5年に変更して', csv)?.value).toBe(5);
    expect(parseStage6Input('試算の既存借入「既存A」の残高を50万円に変更して', csv)?.value).toBe(500000);
  });
  it('新規借入の実行年度を予測年度ラベルとして扱う', () => {
    const op = parseStage6Input('STAGE6の新規借入「設備借入」の借入年度を2027年度に変更して', csv)!;
    expect(op).toMatchObject({ field: 'loan:new:loan-1:drawYear', value: 2027, label: '新規借入「設備借入」の借入年度' });
    expect(stage6DisplayValue(op.field, op.value)).toBe('2027年度');
  });
  it('相談、未登録名、期間超過、不正単位を実行にしない', () => {
    for (const text of ['STAGE6の新規借入「設備借入」の金利を2%に設定したい', 'STAGE6の新規借入「不明」の金利を2%に設定して', 'STAGE6の新規借入「設備借入」の返済期間を0年に設定して', 'STAGE6の新規借入「設備借入」の金利を200%に設定して']) expect(parseStage6Input(text, csv)).toBeNull();
    expect(parseStage6Input('STAGE6の新規借入「設備借入」の金利を2%に設定して', { financePlanAssumptions: { newLoans: [csv.financePlanAssumptions.newLoans[0], csv.financePlanAssumptions.newLoans[0]] } })).toBeNull();
  });
});
