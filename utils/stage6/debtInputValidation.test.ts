import { invalidDrawMonthNameOf, isValidOptionalDrawMonthInput } from './debtInputValidation';

describe('新規借入の実行月入力', () => {
  it.each(['', '   ', '1', '6', '12'])('有効な月入力 %j を受け付ける', (raw) => {
    expect(isValidOptionalDrawMonthInput(raw)).toBe(true);
  });

  it.each(['0', '13', '-1', '1.5', '1.0', 'abc', '1e1'])('範囲外・整数でない入力 %j を拒否する', (raw) => {
    expect(isValidOptionalDrawMonthInput(raw)).toBe(false);
  });

  it('保存拒否の対象を借入名で特定し、名称が空なら新規借入と示す', () => {
    expect(invalidDrawMonthNameOf([
      { name: '設備資金', drawMonth: '13' },
      { name: '', drawMonth: '0' },
    ])).toBe('設備資金');
    expect(invalidDrawMonthNameOf([{ name: ' ', drawMonth: '1.2' }])).toBe('新規借入');
    expect(invalidDrawMonthNameOf([{ name: '有効', drawMonth: '12' }])).toBeNull();
  });
});
