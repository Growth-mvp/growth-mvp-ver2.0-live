import { filingOverview, filingSegmentTable } from './filingSegmentTable';

const names = ['エンバイロメント事業', 'デジタルソサエティ事業', 'エネルギー＆インダストリー事業'];
// Numerical facts and table layout from NGK's 2026 annual filing, report S100YF7M.
const report = `
３．報告セグメントごとの売上高、利益又は損失、資産その他の項目の金額に関する情報
当連結会計年度（自 2025年４月１日 至 2026年３月31日）
（単位：百万円）
報告セグメント
エンバイロメント
事業
デジタル
ソサエティ事業
エネルギー＆
インダストリー
事業
計
外部顧客への売上高 399,469 205,402 65,253 670,125 － 670,125
セグメント利益又は損失(△) 68,617 28,105 △1,322 95,400 △402 94,997
セグメント資産 539,162 242,782 71,460 853,405 389,925 1,243,330
減価償却費 39,813 15,887 1,787 57,487 － 57,487
【関連情報】
`;

test('有報のセグメント注記から円建てPL・BSを読み取る。△のセグメント損失を維持する', () => {
  expect(filingSegmentTable(report, names, 2026)).toEqual([
    { name: names[0], rows: [{ year: 2026, revenue: 399_469_000_000, operatingIncome: 68_617_000_000, totalAssets: 539_162_000_000, depreciation: 39_813_000_000 }] },
    { name: names[1], rows: [{ year: 2026, revenue: 205_402_000_000, operatingIncome: 28_105_000_000, totalAssets: 242_782_000_000, depreciation: 15_887_000_000 }] },
    { name: names[2], rows: [{ year: 2026, revenue: 65_253_000_000, operatingIncome: -1_322_000_000, totalAssets: 71_460_000_000, depreciation: 1_787_000_000 }] },
  ]);
});

test('会計期間・事業名・列合計を照合できない金額は入力候補にしない', () => {
  expect(filingSegmentTable(report, names, 2027)).toEqual([]);
  expect(filingSegmentTable(report, [...names.slice(0, 2), '別事業'], 2026)).toEqual([]);
  expect(filingSegmentTable(report.replace('399,469', '999,469'), names, 2026)).toEqual([]);
});

test('事業の内容の見出しごとに、その事業の概要を取得する', () => {
  expect([...filingOverview(
    '〔エンバイロメント事業〕産業用セラミックスの製造・販売を行う。〔デジタルソサエティ事業〕半導体製造装置向け部品を提供する。',
    names,
  )]).toEqual([
    [names[0], '産業用セラミックスの製造・販売を行う。'],
    [names[1], '半導体製造装置向け部品を提供する。'],
  ]);
});

test('明細の合計を照合できない場合は減価償却費の補完を見送る', () => {
  const rows = filingSegmentTable(report.replace('57,487', '58,000'), names, 2026);
  expect(rows).toHaveLength(3);
  expect(rows.every(({ rows }) => rows[0].depreciation === undefined)).toBe(true);
});
