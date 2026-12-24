import type { CsvRow } from '@/lib/autofill/edinetZip';
import { reportableNames, reportableNamesFromFacts, segmentLabels, segmentValues } from './reportableSegments';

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

const steel = 'SteelCanManufacturerReportableSegmentsMember';
const lease = 'RealEstateLeaseReportableSegmentsMember';
const memberLabels = new Map([[steel, '金属缶製造販売事業'], [lease, '不動産賃貸事業']]);
const memberRow = (member: string, fields: Partial<CsvRow>) => row({ contextId: `CurrentYearDuration_${code}${member}`, ...fields });

test('説明文がなくても、当期の連結セグメント値があるXBRLメンバーの日本語ラベルを事業名にする', () => {
  expect(reportableNamesFromFacts([memberRow(steel, { value: '11278329000' }), memberRow(lease, { value: '163917000' })], memberLabels))
    .toEqual(['金属缶製造販売事業', '不動産賃貸事業']);
  expect(reportableNamesFromFacts([
    row({ contextId: `CurrentYearDuration_NonConsolidatedMember_${code}${lease}`, value: '1' }),
    memberRow(lease, { scope: '個別', value: '1' }),
    memberRow(steel, { unit: 'USD', value: '1' }),
  ], memberLabels)).toEqual([]);
  expect(reportableNamesFromFacts([memberRow(steel, { value: '1' })], new Map())).toEqual([]);
});

test('日本製罐型の事業別値を、符号と円単位を保ったまま年度別に読む', () => {
  const rows = [
    memberRow(steel, { value: '11278329000' }),
    memberRow(steel, { elementId: 'jpcrp_cor:SegmentProfitLoss', label: 'セグメント利益又は損失', value: '-391504000' }),
    row({ contextId: `CurrentYearInstant_${code}${steel}`, elementId: 'jpcrp_cor:SegmentAssets', label: 'セグメント資産', value: '8715360000' }),
    memberRow(lease, { value: '163917000' }),
    memberRow(lease, { elementId: 'jpcrp_cor:SegmentProfitLoss', label: 'セグメント利益又は損失', value: '83641000' }),
    row({ contextId: `CurrentYearInstant_${code}${lease}`, elementId: 'jpcrp_cor:SegmentAssets', label: 'セグメント資産', value: '561675000' }),
  ];
  expect(segmentValues(rows, 2026, reportableNamesFromFacts(rows, memberLabels), memberLabels)).toEqual([
    { name: '金属缶製造販売事業', rows: [{ year: 2026, revenue: 11_278_329_000, operatingIncome: -391_504_000, totalAssets: 8_715_360_000 }] },
    { name: '不動産賃貸事業', rows: [{ year: 2026, revenue: 163_917_000, operatingIncome: 83_641_000, totalAssets: 561_675_000 }] },
  ]);
});
