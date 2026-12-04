import { countKrsOf, parseStage5KrIntent, yearOf } from './stage5Kr';

describe('parseStage5KrIntent', () => {
  it('年の指定がなければ、年は今年として扱う（呼び出し側で決める）', () => {
    expect(parseStage5KrIntent('この案件の3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: null, month: 3, value: 12 });
    expect(parseStage5KrIntent('この案件の３月のKPI実績を１２件で登録して。')).toEqual({ kind: 'kr-actual', year: null, month: 3, value: 12 });
  });

  it('西暦・来年などの年を、そのまま読む', () => {
    expect(parseStage5KrIntent('この案件の2025年3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { absolute: 2025 }, month: 3, value: 12 });
    expect(parseStage5KrIntent('この案件の来年の3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { offset: 1 }, month: 3, value: 12 });
    expect(parseStage5KrIntent('この案件の今年3月のKPI実績を12件で登録して')).toEqual({ kind: 'kr-actual', year: { offset: 0 }, month: 3, value: 12 });
  });

  it('件数が小数・負・月が範囲外なら読まない', () => {
    expect(parseStage5KrIntent('3月のKPI実績を1.5件で登録して')).toBeNull();
    expect(parseStage5KrIntent('3月のKPI実績を-2件で登録して')).toBeNull();
    expect(parseStage5KrIntent('13月のKPI実績を2件で登録して')).toBeNull();
  });

  it('相談は登録として読まない', () => {
    expect(parseStage5KrIntent('この案件の3月のKPI実績は何件ですか？')).toBeNull();
    expect(parseStage5KrIntent('この案件の3月のKPI実績を12件で登録してよいか？')).toBeNull();
    expect(parseStage5KrIntent('3月のKPI実績を12％で登録して')).toBeNull();
  });
});

describe('yearOf', () => {
  it('指定がなければ今年、西暦はそのまま、相対は今年からの差で決める', () => {
    expect(yearOf(null, 2026)).toBe(2026);
    expect(yearOf({ absolute: 2025 }, 2026)).toBe(2025);
    expect(yearOf({ offset: 1 }, 2026)).toBe(2027);
  });
});

describe('countKrsOf', () => {
  it('単位が「件」で、識別子のあるKPIだけを返す', () => {
    const krs = [
      { id: 'a', label: '継続率', unit: '%' },
      { id: 'b', label: '送付件数', unit: '件' },
      { label: '識別子のない件数', unit: '件' },
      { id: 'c', label: '訪問件数', unit: '件' },
    ];
    expect(countKrsOf(krs).map((k) => k.id)).toEqual(['b', 'c']);
    expect(countKrsOf(undefined)).toEqual([]);
  });
});
