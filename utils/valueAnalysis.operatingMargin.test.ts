import {
  computeOperatingMarginFromPL,
  computeStage1ValueAnalysis,
  computeValueAnalysisFromSummary,
  readOperatingIncome,
} from './valueAnalysis';
import { buildValueAnalysisBlock } from '@/lib/ceoChat/stage1Blocks';

const camelRows = [
  { year: 2024, business_unit: '本体', revenue: 1_980_000_000, operatingIncome: 27_000_000 },
  { year: 2025, business_unit: '本体', revenue: 2_000_000_000, operatingIncome: 18_000_000 },
];
const snakeRows = [
  { year: 2024, business_unit: '本体', revenue: 1_980_000_000, operating_income: 27_000_000 },
  { year: 2025, business_unit: '本体', revenue: 2_000_000_000, operating_income: 18_000_000 },
];

describe('営業利益の表記と欠損（0円と区別する）', () => {
  it('operatingIncome と operating_income のどちらの表記でも同じ値を読む', () => {
    expect(readOperatingIncome({ operatingIncome: 18 })).toBe(18);
    expect(readOperatingIncome({ operating_income: 18 })).toBe(18);
    expect(readOperatingIncome({ operatingIncome: '1,800' })).toBe(1800);
  });

  it('登録がなければ undefined、実際の0円は 0 のまま', () => {
    expect(readOperatingIncome({ revenue: 100 })).toBeUndefined();
    expect(readOperatingIncome({ operatingIncome: null })).toBeUndefined();
    expect(readOperatingIncome({ operatingIncome: 0 })).toBe(0);
  });

  it('表記が違っても、財務サマリの営業利益率は同じ（0.9%）になる', () => {
    expect(computeValueAnalysisFromSummary(camelRows as any).operatingMarginPctLatest).toBeCloseTo(0.9, 6);
    expect(computeValueAnalysisFromSummary(snakeRows as any).operatingMarginPctLatest).toBeCloseTo(0.9, 6);
  });

  it('営業利益が登録されていない年は、営業利益率を 0.0% にせず未算定にする', () => {
    const noOp = [{ year: 2025, business_unit: '本体', revenue: 2_000_000_000 }];
    expect(computeValueAnalysisFromSummary(noOp as any).operatingMarginPctLatest).toBeUndefined();
  });

  it('実際の営業利益が0円の年は、営業利益率 0.0% として扱う', () => {
    const zero = [{ year: 2025, business_unit: '本体', revenue: 2_000_000_000, operating_income: 0 }];
    expect(computeValueAnalysisFromSummary(zero as any).operatingMarginPctLatest).toBe(0);
  });

  it.each([undefined, null, '', '   ', 'not-a-number'])(
    '旧financeSummaryで売上が %p の年はCAGRと営業利益率を未算定にする',
    (revenue) => {
    const rows = [
      { year: 2023, business_unit: '本体', revenue: 100, operating_income: 10 },
      { year: 2024, business_unit: '本体', revenue, operating_income: 12 },
    ];
    const result = computeValueAnalysisFromSummary(rows as any);
    expect(result.revenueCagrPct).toBeUndefined();
    expect(result.operatingMarginPctLatest).toBeUndefined();
    },
  );

  it('売上0円は欠損と区別し、正常な0円の計算結果を維持する', () => {
    const rows = [
      { year: 2023, business_unit: '本体', revenue: 100, operating_income: 10 },
      { year: 2024, business_unit: '本体', revenue: 0, operating_income: 0 },
    ];
    const result = computeValueAnalysisFromSummary(rows as any);
    expect(result.revenueCagrPct).toBeUndefined();
    expect(result.operatingMarginPctLatest).toBeUndefined();
  });

  it('一部事業の売上0円は有効値として全社合算に含める', () => {
    const rows = [
      { year: 2025, business_unit: 'A', revenue: 0, operating_income: 0 },
      { year: 2025, business_unit: 'B', revenue: 100, operating_income: 10 },
    ];
    expect(computeValueAnalysisFromSummary(rows as any).operatingMarginPctLatest).toBe(10);
  });

  it('PL の営業利益が欠損なら未算定、0円なら 0%', () => {
    expect(computeOperatingMarginFromPL([{ year: 2025, revenue: 2_000_000_000 }] as any)).toBeUndefined();
    expect(computeOperatingMarginFromPL([{ year: 2025, revenue: 2_000_000_000, operatingIncome: 0 }] as any)).toBe(0);
  });

  it('STAGE1 の計算元（PL 優先）でも、PL の営業利益が有効なら同じ 0.9% を返す', () => {
    const pl = [{ year: 2025, revenue: 2_000_000_000, operatingIncome: 18_000_000 }];
    expect(computeStage1ValueAnalysis({ financePL: pl as any, financeSummary: [] as any }).company.operatingMarginPctLatest).toBeCloseTo(0.9, 6);
  });

  it('AI へ渡すブロックは、営業利益率が未算定のとき 0.0% と書かない', () => {
    const block = buildValueAnalysisBlock({ operatingMarginPctLatest: undefined, revenueCagrPct: undefined } as any, undefined);
    expect(block).toContain('② 営業利益率（最新年）: データなし');
    expect(block).not.toContain('0.0%');
  });
});
