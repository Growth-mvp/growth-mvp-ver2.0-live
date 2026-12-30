import { combineDisclosures, filingDetails } from './filingDetails';
import type { CsvRow } from './edinetZip';
import { buildDocumentCandidate } from './publicCandidate';

test('利益指標の定義が確認できないセグメント利益は営業利益にしない', () => {
  const rows = ['SalesToExternalCustomers', 'SegmentProfitLoss'].map(
    (k) =>
      ({
        contextId: 'CurrentYearDuration_XReportableSegmentsMember',
        elementId: 'ext:' + k,
        scope: '連結',
        unit: '円',
        value: '40',
        label: '',
      }) as CsvRow,
  );
  const result = filingDetails(rows, 2026, new Map([['XReportableSegmentsMember', '設備事業']]), null, '');
  expect(result[0].rows).toEqual([{ year: 2026, revenue: 40 }]);
});

test('5期を名前・年度・項目で統合し、不一致の項目だけ保留する', () => {
  const result = combineDisclosures(
    [
      [{ name: 'Ａ', rows: [{ year: 2026, revenue: 0 }] }],
      [
        {
          name: 'A',
          rows: [
            { year: 2026, revenue: 5, totalAssets: 8 },
            { year: 2022, revenue: 22 },
            { year: 2021, revenue: 21 },
          ],
        },
      ],
    ],
    2026,
  );
  expect(result[0].rows).toEqual([
    { year: 2022, revenue: 22 },
    { year: 2026, totalAssets: 8 },
  ]);
  expect(result[0].conflicts).toEqual([{ name: 'A', year: 2026, field: 'revenue', amounts: [0, 5] }]);
  expect(
    combineDisclosures([result, [{ name: 'A', rows: [{ year: 2026, revenue: 5 }] }]], 2026)[0].rows.at(-1)?.revenue,
  ).toBeUndefined();
});

test('不一致項目だけを自動登録から外し、別表の販管費・在庫・支払利息を残す', () => {
  const result = buildDocumentCandidate({
    autoPilotCompany: '試験工業',
    profiles: [{ companyName: { value: '試験工業', where: 'a' } }],
    fetchedAt: 'now',
    candidates: [{ revenue: 12, sga: 0 }, { revenue: 8, interest: 2 }, { inventory: 10 }].map((fields, i) => ({
      year: 2025,
      kind: i === 2 ? 'companyBS' : 'companyPL',
      fields,
      source: '連結',
      confidence: 1,
      sheetUnit: '千円',
    })),
  });
  if (result.status !== 'FOUND') throw new Error();
  const row = result.candidate.finance[0];
  expect(row.revenue).toBeUndefined();
  expect([row.sga?.value, row.interest?.value, row.inventory?.value]).toEqual([0, 2000, 10000]);
});
