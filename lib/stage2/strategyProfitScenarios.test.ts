import { buildStrategyProfitScenarios, missingProfitScenarioProse } from './strategyProfitScenarios';

const actual = { year: 2026, sales: 11442.246, operatingProfit: -307.863 };
const goals = [
  { label: '売上高', base: 12000, unit: '百万円', dueYear: 2029 },
  { label: '営業利益', base: 2, unit: '億円', dueYear: 2029 },
];
const segments = [
  { name: '金属缶', fiscalYear: 2026, revenueYen: 11278329000, operatingIncomeYen: -391504000 },
  { name: '不動産賃貸', fiscalYear: 2026, revenueYen: 163917000, operatingIncomeYen: 83641000 },
];

test('同じ年度と範囲のPLで検算し、確認済みの試算を重複させない', () => {
  const result = buildStrategyProfitScenarios(actual, [2026], goals, segments);
  expect(result).toMatchObject({ incrementalMargin: 91.1, breakEven: { name: '金属缶', remainingGapMillionYen: 116.359 } });
  const prose = missingProfitScenarioProse('', result);
  expect(prose).toContain('91.1％');
  expect(prose).toContain('1.16億円');
  expect(missingProfitScenarioProse(prose, result)).toBe('');
});

test('全社実績と事業別の算定範囲が一致しなければ、事業別の黒字化試算は作らない', () => {
  const incomplete = [{ ...segments[0], revenueYen: 10000000000 }, segments[1]];
  const result = buildStrategyProfitScenarios(actual, [2026], goals, incomplete);
  expect(result?.incrementalMargin).toBe(91.1);
  expect(result?.breakEven).toBeUndefined();
  expect(buildStrategyProfitScenarios(actual, [], goals, segments)).toBeUndefined();
});

test.each(['約1億1,600万円', '約1.16億円', '約116.359百万円', '約116,359,000円'])(
  '第1章に同じ条件付き試算が別の金額表記（%s）であれば重複追記しない', (amount) => {
    const result = buildStrategyProfitScenarios(actual, [2026], goals, segments);
    const body = `金属缶を収支均衡まで改善し、他事業の営業利益が横ばいでも、目標には${amount}の利益の上積みが必要である。`;
    expect(missingProfitScenarioProse(body, result)).not.toContain('金属缶を収支均衡まで改善');
  },
);

test('事業名を明記して利益横ばいを示した場合も、同じ条件付き試算を重複追記しない', () => {
  const result = buildStrategyProfitScenarios(actual, [2026], goals, segments);
  const body = '金属缶を収支均衡まで改善しても、不動産賃貸の営業利益が横ばいなら、目標まで約1.16億円の上積みが必要である。';
  expect(missingProfitScenarioProse(body, result)).not.toContain('他事業の営業利益が横ばいと仮定しても');
});

test('金額だけが一致しても、前提の違う文章には条件付き試算を補う', () => {
  const result = buildStrategyProfitScenarios(actual, [2026], goals, segments);
  expect(missingProfitScenarioProse('約1億1,600万円の利益改善を検討する。', result)).toContain('金属缶を収支均衡まで改善');
});
