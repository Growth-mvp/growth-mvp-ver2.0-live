import { formatManYen, formatYenWithCommas, manInputToYen, yenToManInput } from './moneyInput';

describe('金額の単位変換（万円 ⇄ 円）', () => {
  it('万円の入力を円に変換する（小数も使える）', () => {
    expect(manInputToYen('1')).toBe(10_000);
    expect(manInputToYen('1.5')).toBe(15_000);
    expect(manInputToYen('0.0001')).toBe(1);
    expect(manInputToYen('1,234.5')).toBe(12_345_000);
    expect(manInputToYen('0')).toBe(0);
  });

  it('空欄・数字でない値・負の値は未入力（undefined）にし、0円にはしない', () => {
    expect(manInputToYen('')).toBeUndefined();
    expect(manInputToYen('   ')).toBeUndefined();
    expect(manInputToYen('abc')).toBeUndefined();
    expect(manInputToYen('-1')).toBeUndefined();
  });

  it('1円未満は四捨五入し、保存は円の整数になる', () => {
    expect(manInputToYen('0.00005')).toBe(1);
    expect(Number.isInteger(manInputToYen('12.3456789') as number)).toBe(true);
  });

  it('円の値を入力欄の万円に戻すと、再び同じ円の値になる（読み込み・再保存で金額が変わらない）', () => {
    for (const yen of [0, 1, 9_999, 10_000, 1_234_567, 123_456_789, 7_200_000]) {
      expect(manInputToYen(yenToManInput(yen))).toBe(yen);
    }
  });

  it('未入力は空欄として表し、0円とは区別する', () => {
    expect(yenToManInput(undefined)).toBe('');
    expect(yenToManInput(0)).toBe('0');
    expect(yenToManInput(1_000_000)).toBe('100');
  });

  it('表示用の金額は万円・円の桁区切りで示す', () => {
    expect(formatManYen(12_000_000)).toBe('1,200万円');
    expect(formatManYen(12_345_000)).toBe('1,234.5万円');
    expect(formatYenWithCommas(1_234_567)).toBe('1,234,567円');
  });
});
