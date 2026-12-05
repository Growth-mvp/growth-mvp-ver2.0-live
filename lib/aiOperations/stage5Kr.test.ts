import { matchingKrsOf, numericKrsOf, parseStage5KrIntent, yearOf } from './stage5Kr';

describe('parseStage5KrIntent', () => {
  it('年の指定がなければ、年は今年として扱う（呼び出し側で決める）', () => {
    expect(parseStage5KrIntent('この案件の3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: null, month: 3, value: 12, unit: '件' });
    expect(parseStage5KrIntent('この案件の３月のKPI実績を１２件で登録して。')).toEqual({ kind: 'kr-actual', year: null, month: 3, value: 12, unit: '件' });
  });

  it('西暦・来年などの年を、そのまま読む', () => {
    expect(parseStage5KrIntent('この案件の2025年3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { absolute: 2025 }, month: 3, value: 12, unit: '件' });
    expect(parseStage5KrIntent('この案件の来年の3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { offset: 1 }, month: 3, value: 12, unit: '件' });
    expect(parseStage5KrIntent('この案件の今年3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { offset: 0 }, month: 3, value: 12, unit: '件' });
  });

  it('負・桁数超過・月が範囲外なら読まない', () => {
    expect(parseStage5KrIntent('3月のKPI実績を-2件で登録して')).toBeNull();
    expect(parseStage5KrIntent('3月のKPI実績を1.12345％で登録して')).toBeNull();
    expect(parseStage5KrIntent('13月のKPI実績を2件で登録して')).toBeNull();
  });

  it('単位と指定されたKPI名を保持し、割合の小数も扱う', () => {
    expect(parseStage5KrIntent('「継続率」の3月のKPI実績を82.5％で登録して')).toEqual({
      kind: 'kr-actual', year: null, month: 3, value: 82.5, unit: '%', krLabel: '継続率',
    });
    expect(parseStage5KrIntent('3月のKPI実績を4.5社で登録して')?.unit).toBe('社');
  });

  it('相談は登録として読まない', () => {
    expect(parseStage5KrIntent('この案件の3月のKPI実績は何件ですか？')).toBeNull();
    expect(parseStage5KrIntent('この案件の3月のKPI実績を12件で登録してよいか？')).toBeNull();
    expect(parseStage5KrIntent('3月のKPI実績を12％で登録して')?.unit).toBe('%');
  });
});

describe('yearOf', () => {
  it('指定がなければ今年、西暦はそのまま、相対は今年からの差で決める', () => {
    expect(yearOf(null, 2026)).toBe(2026);
    expect(yearOf({ absolute: 2025 }, 2026)).toBe(2025);
    expect(yearOf({ offset: 1 }, 2026)).toBe(2027);
  });
});

describe('numericKrsOf', () => {
  it('識別子と単位があるKPIだけを返す', () => {
    const krs = [
      { id: 'a', label: '継続率', unit: '%' },
      { id: 'b', label: '送付件数', unit: '件' },
      { label: '識別子のない件数', unit: '件' },
      { id: 'c', label: '訪問件数', unit: '件' },
    ];
    expect(numericKrsOf(krs).map((k) => k.id)).toEqual(['a', 'b', 'c']);
    expect(numericKrsOf(undefined)).toEqual([]);
  });
});

it('KPI名と単位を併せて照合し、同じ単位の別KPIを候補から外す', () => {
  const krs = [
    { id: 'a', label: '継続率', unit: '％' },
    { id: 'b', label: '解約率', unit: '%' },
    { id: 'c', label: '問合せ数', unit: '件' },
  ];
  expect(matchingKrsOf(krs, '%').map((k) => k.id)).toEqual(['a', 'b']);
  expect(matchingKrsOf(krs, '%', '継続率').map((k) => k.id)).toEqual(['a']);
});

describe('製造・物流などのKPI単位', () => {
  it.each(['台', '枚', '個', '本', '点', 'kg', 'km', 'm', 't'])('%sを名称・単位に一致するKRへ登録できる', (unit) => {
    expect(parseStage5KrIntent(`2027年3月のKPI実績を12${unit}で登録して`)).toMatchObject({ value: 12, unit });
    expect(matchingKrsOf([{ id: 'a', label: '生産量', unit }, { id: 'b', label: '他', unit: '件' }], unit, '生産量')).toHaveLength(1);
  });
});
