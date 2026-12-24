import type { CompanyTarget } from '@/types/strategy';
import { applyGoals, goalFieldsSchema, initialGoalFields } from './goals';

const row = (id: string, label: string, base: number, unit: string): CompanyTarget => ({
  id, label, base, unit, dueYear: 2029, linkedIssueIds: ['既存の論点'], rationale: '',
});

test('登録済みの目標を百万円で初期表示し、再開時に変換だけで既存レコードを書き直さない', () => {
  const targets = [row('revenue', '売上高', 7200, '億円'), row('op', '営業利益', -14, '億円')];
  const initial = initialGoalFields(targets);
  expect(initial).toEqual({ year: '2029', revenue: '720000', operatingProfit: '-1400' });
  const applied = applyGoals(targets, goalFieldsSchema.parse(initial));
  expect(applied[0]).toBe(targets[0]);
  expect(applied[1]).toBe(targets[1]);
});

test('目標を変更する場合だけ金額と年度を更新し、ID・論点・別の指標を維持する', () => {
  const targets = [row('revenue', '売上高', 7200, '億円'), row('op', '営業利益', 800, '億円'), row('margin', '営業利益率', 11, '%')];
  const applied = applyGoals(targets, goalFieldsSchema.parse({ year: '2030', revenue: '７５０，０００', operatingProfit: '90,000' }));
  expect(applied[0]).toMatchObject({ id: 'revenue', dueYear: 2030, unit: '百万円', base: 750000, linkedIssueIds: ['既存の論点'] });
  expect(applied[2]).toBe(targets[2]);
});

test('年度や利益が空欄の場合に0として登録しない', () => {
  expect(goalFieldsSchema.safeParse({ year: '2029', revenue: '100', operatingProfit: '' }).success).toBe(false);
  expect(goalFieldsSchema.safeParse({ year: '2029', revenue: '100', operatingProfit: '0' }).success).toBe(true);
});
