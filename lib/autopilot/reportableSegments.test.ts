import type { CsvRow } from '@/lib/autofill/edinetZip';
import { reportableNames, segmentLabels, segmentValues } from './reportableSegments';

const names = ['エンバイロメント事業', 'デジタルソサエティ事業', 'エネルギー＆インダストリー事業'];
const code = 'jpcrp030000-asr_E01137-000_';
const environment = 'EnvironmentReportableSegmentsMember';
const digital = 'DigitalSocietyReportableSegmentsMember';

const row = (fields: Partial<CsvRow> = {}): CsvRow => ({
  elementId: 'jpcrp_cor:SalesToExternalCustomers', label: '外部顧客への売上高', contextId: `CurrentYearDuration_${code}${environment}`,
  relativePeriod: '当期', scope: '連結', periodType: '期間', unitId: 'JPY', unit: '円', value: '399469000000',
  ...fields,
});

test('報告セグメントの宣言から3名称を取得し、事業本部名と混ぜない', () => {
  const text = `「エンバイロメント事業本部」を含む体制のため、<p>「${names[0]}」、「${names[1]}」及び「${names[2]}」の３つを報告セグメントとしております。</p>`;
  expect(reportableNames([row({ elementId: 'jpcrp_cor:DescriptionOfReportableSegmentsTextBlock', contextId: 'CurrentYearDuration', value: text })], null))
    .toEqual(names);
});

test('事業説明に区分が同一と明記されているときは正しい数の見出しだけを使う', () => {
  const headings = names.map((name) => `〔${name}〕説明文`).join('');
  expect(reportableNames([], `次の３事業区分は（セグメント情報等）に掲げるセグメントの区分と同一です。${headings}`)).toEqual(names);
  expect(reportableNames([], headings)).toEqual([]);
});

test('同じXBRLメンバーの名称と数値を照合し、CSVの順番や内部売上に影響されない', () => {
  const xml = `
  <link:loc xlink:href="report.xsd#${code}${environment}" xlink:label="loc_e"/>
  <link:loc xlink:href="report.xsd#${code}${digital}" xlink:label="loc_d"/>
  <link:label xml:lang="ja" xlink:role="http://www.xbrl.org/2003/role/label" xlink:label="d">${names[1]}</link:label>
  <link:label xml:lang="ja" xlink:role="http://www.xbrl.org/2003/role/label" xlink:label="e">${names[0]}</link:label>
  <link:labelArc xlink:from="loc_d" xlink:to="d"/>
  <link:labelArc xlink:from="loc_e" xlink:to="e"/>`;
  const contextId = `CurrentYearDuration_${code}${digital}`;
  expect(segmentValues([
    row({ value: '205402000000', contextId, scope: 'その他' }),
    row({ value: '6000000', contextId, elementId: 'jpcrp_cor:IntersegmentSalesOrTransfers', label: 'セグメント間の内部売上高' }),
    row(),
    row({ elementId: 'jpcrp_cor:SegmentProfitLoss', label: 'セグメント利益又は損失', value: '68617000000' }),
    row({ value: '390371000000', contextId: `Prior1YearDuration_${code}${environment}` }),
    row({ value: '99', contextId: `CurrentYearDuration_NonConsolidatedMember_${code}${environment}` }),
  ], 2026, names, segmentLabels(xml))).toEqual([
    { name: names[1], rows: [{ year: 2026, revenue: 205_402_000_000 }] },
    { name: names[0], rows: [{ year: 2025, revenue: 390_371_000_000 }, { year: 2026, revenue: 399_469_000_000, operatingIncome: 68_617_000_000 }] },
  ]);
  expect(segmentValues([row()], 2026, names, new Map())).toEqual([]);
  expect(segmentValues([row(), row({ value: '90' })], 2026, names, segmentLabels(xml))).toEqual([]);
});
