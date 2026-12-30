/** @jest-environment node */
import { CodeListIndex, getCodeListIndex, type CodeListEntry } from '@/lib/autofill/edinetCodeList';
import { findAnnualReportForPeriod } from '@/lib/autofill/edinetIdentify';
import { downloadEdinetCsvZip, downloadEdinetFilingZip } from '@/lib/autofill/edinetDocuments';
import { decodeEdinetText, parseEdinetCsv, readZipEntries, type CsvRow } from '@/lib/autofill/edinetZip';
import { extractFacts } from '@/lib/autofill/xbrlFacts';
import { searchPublicCompanyProfile } from '@/lib/autofill/publicSearch';
import { readFilingPdf } from './readFilingPdf';
import { collectPublicData } from './publicData';
import { publicFinanceIndicators, type Snapshot } from './schema';

jest.mock('@/lib/autofill/edinetCodeList', () => ({
  ...jest.requireActual('@/lib/autofill/edinetCodeList'), getCodeListIndex: jest.fn(),
}));
jest.mock('@/lib/autofill/edinetIdentify', () => ({
  ...jest.requireActual('@/lib/autofill/edinetIdentify'), findAnnualReportForPeriod: jest.fn(),
  recentPeriodEnds: jest.fn(() => ['2026-03-31']),
}));
jest.mock('@/lib/autofill/edinetDocuments');
jest.mock('@/lib/autofill/edinetZip');
jest.mock('@/lib/autofill/xbrlFacts');
jest.mock('@/lib/autofill/publicSearch');
jest.mock('@/lib/autofill/officialSite',()=>({collectSite:jest.fn().mockResolvedValue(null)}));
jest.mock('./readFilingPdf', () => ({ readFilingPdf: jest.fn().mockResolvedValue('') }));

const savedEdinet = process.env.EDINET_API_KEY;
const savedOpenAI = process.env.OPENAI_API_KEY;
const companyName = 'ＮＧＫ株式会社';
const snapshot: Snapshot = {
  companyName, revision: 'a'.repeat(64), asOfMonth: '2026-12', industry: '', business: '', customerSegment: '', segments: [],
  principles: { mission: '', vision: '', values: '', ceoIntent: '' }, targets: [], actuals: [], registeredIssues: [],
  indicators: { operatingMarginPct: null, revenueCagrPct: null, roicPct: null },
  departments: [{ id: 'company-wide', name: '全社', basis: 'proposed', mission: '', existingProjects: [] }],
  missing: [],
};
const filer: CodeListEntry = {
  name: 'NGK株式会社', nameKana: '', edinetCode: 'E00001', secCode: '1234', address: '', listed: true,
  consolidated: true, fiscalYearEndMonth: 3, fiscalYearEndDay: 31, industryName: null, corporateNumber: null,
};
const sourceDoc = {
  docId: 'S100TEST', secCode: '1234', edinetCode: filer.edinetCode, filerName: filer.name,
  docTypeCode: '120', docDescription: null, periodStart: '2025-04-01', periodEnd: '2026-03-31',
  submitDate: '2026-06-25', withdrawn: false,
};
const facts = {
  periodEnd: '2026-03-31', fiscalYearEndMonth: 3, fiscalYear: 2026, filerNameDei: filer.name,
  companyName: filer.name, address: null, exchange: null, employees: null,
  businessText: '<p>セラミック製品を製造する。</p>', accountingStandard: null, bs: [], checks: [], issues: [],
  consolidationConfirmed: true, pl: [{ year: 2025, revenue: 80_000_000 }, { year: 2026, revenue: 100_000_000, operatingIncome: 8_000_000 }],
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EDINET_API_KEY = 'fixture';
  process.env.OPENAI_API_KEY = 'fixture';
  jest.mocked(readFilingPdf).mockResolvedValue('');
  jest.mocked(getCodeListIndex).mockResolvedValue(new CodeListIndex([filer]));
  jest.mocked(findAnnualReportForPeriod).mockResolvedValue({ status: 'FOUND', annual: sourceDoc, amendments: [], scannedDays: 1 });
  jest.mocked(downloadEdinetCsvZip).mockResolvedValue(Buffer.from('fixture'));
  jest.mocked(downloadEdinetFilingZip).mockResolvedValue(Buffer.from('fixture'));
  jest.mocked(parseEdinetCsv).mockReturnValue([]);
  jest.mocked(readZipEntries).mockReset().mockReturnValue([{ name: 'jpcrp030000-asr-fixture.csv', data: Buffer.from('fixture') }]);
  jest.mocked(extractFacts).mockReturnValue(facts);
  jest.mocked(searchPublicCompanyProfile).mockResolvedValue({
    status: 'completed', confirmedOn: '2026-12-22', facts: [
      { text: '会社名: NGK株式会社', sources: [{ title: '会社概要', url: 'https://example.com' }] },
      { text: '事業内容: 公開資料の事業内容', sources: [{ title: '会社概要', url: 'https://example.com' }] },
    ] as Awaited<ReturnType<typeof searchPublicCompanyProfile>>['facts'],
  });
});

afterAll(() => {
  if (savedEdinet === undefined) delete process.env.EDINET_API_KEY;
  else process.env.EDINET_API_KEY = savedEdinet;
  if (savedOpenAI === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedOpenAI;
});

test('全角社名を照合し、連結財務を百万円に換算して出典を残す', async () => {
  const result = await collectPublicData(snapshot, new AbortController().signal);
  expect(result?.evidence.business?.text).toBe('セラミック製品を製造する。');
  expect(result?.stage1Inputs).toMatchObject({ ticker: '1234', fiscalYearEnd: '3', pl: facts.pl });
  expect(result?.evidence.financials).toEqual({
    source: { kind: 'EDINET', docId: 'S100TEST', periodEnd: '2026-03-31' },
    actuals: [{ year: 2026, revenueMJPY: 100, operatingIncomeMJPY: 8 },
      { year: 2025, revenueMJPY: 80, operatingIncomeMJPY: null }],
  });
  expect(publicFinanceIndicators(result!.evidence.financials!.actuals)).toEqual({
    operatingMarginPct: 8, revenueCagrPct: 25, roicPct: null,
  });
});

test('部分一致の別法人のEDINET財務は使わず、会社名を確認できたWeb候補だけ残す', async () => {
  jest.mocked(getCodeListIndex).mockResolvedValue(new CodeListIndex([{ ...filer, name: 'NGK関連株式会社' }]));
  const result = await collectPublicData(snapshot, new AbortController().signal);
  expect(findAnnualReportForPeriod).not.toHaveBeenCalled();
  expect(result?.evidence.financials).toBeNull();
  expect(result?.evidence.business).toEqual({
    text: '【AI要約】公開資料の事業内容', source: { kind: 'WEB', url: 'https://example.com' },
  });
});

test('事業内容と財務の両方が登録済みなら公開情報を検索しない', async () => {
  const result = await collectPublicData({
    ...snapshot, business: '登録事業', needsSegmentData: false, actuals: [{ year: 2025, revenueMJPY: 80, operatingIncomeMJPY: 6 }],
  }, new AbortController().signal);
  expect(result).toBeUndefined();
  expect(getCodeListIndex).not.toHaveBeenCalled();
  expect(searchPublicCompanyProfile).not.toHaveBeenCalled();
});

test('連結照合ができない財務を公表実績として表示しない', async () => {
  jest.mocked(extractFacts).mockReturnValue({ ...facts, consolidationConfirmed: false });
  const result = await collectPublicData(snapshot, new AbortController().signal);
  expect(result?.evidence.financials).toBeNull();
  expect(result?.evidence.notices).toContain('EDINETから照合済みの財務実績を取得できませんでした。');
});

test('企業情報・全社PLが入力済みでも、報告セグメントの未登録時はEDINETから補う', async () => {
  const businessText = '次の３事業区分はセグメントの区分と同一です。〔エンバイロメント事業〕〔デジタルソサエティ事業〕〔エネルギー＆インダストリー事業〕';
  jest.mocked(extractFacts).mockReturnValue({ ...facts, businessText });
  const result = await collectPublicData({
    ...snapshot, business: '登録事業', needsSegmentData: true,
    actuals: [{ year: 2026, revenueMJPY: 100, operatingIncomeMJPY: 8 }],
  }, new AbortController().signal);
  expect(getCodeListIndex).toHaveBeenCalled();
  expect(searchPublicCompanyProfile).not.toHaveBeenCalled();
  expect(result?.stage1Inputs?.segmentNames).toEqual(['エンバイロメント事業', 'デジタルソサエティ事業', 'エネルギー＆インダストリー事業']);
  expect(result?.stage1Inputs?.pl).toBeUndefined();
  expect(result?.evidence.financials).toBeNull();
});

test('提出本文の日本語ラベルを使って、事業別の数値をSTAGE1向けの円単位で返す', async () => {
  jest.mocked(extractFacts).mockReturnValue({
    ...facts, businessText: '次の１事業区分はセグメントの区分と同一です。〔環境事業〕',
  });
  jest.mocked(parseEdinetCsv).mockReturnValue([{
    elementId: 'jpcrp_cor:SalesToExternalCustomers', label: '外部顧客への売上高',
    contextId: 'CurrentYearDuration_jpcrp030000-asr_E00001-000_EnvironmentReportableSegmentsMember',
    relativePeriod: '当期', scope: '連結', periodType: '期間', unitId: 'JPY', unit: '円', value: '399469000000',
  }]);
  const xml = '<link:loc xlink:href="fixture.xsd#jpcrp030000-asr_E00001-000_EnvironmentReportableSegmentsMember" xlink:label="ref_e"/>' +
    '<link:label xml:lang="ja" xlink:role="http://www.xbrl.org/2003/role/label" xlink:label="label_e">環境事業</link:label>' +
    '<link:labelArc xlink:from="ref_e" xlink:to="label_e"/>';
  jest.mocked(readZipEntries)
    .mockReturnValueOnce([{ name: 'jpcrp030000-asr-fixture.csv', data: Buffer.from('fixture') }])
    .mockReturnValueOnce([{ name: 'XBRL/PublicDoc/jpcrp030000-asr-fixture_lab.xml', data: Buffer.from(xml) }]);
  jest.mocked(decodeEdinetText).mockImplementation((data) => data.toString('utf8'));
  const result = await collectPublicData(snapshot, new AbortController().signal);
  expect(result?.stage1Inputs?.segmentActuals).toEqual([{ name: '環境事業', rows: [{ year: 2026, revenue: 399_469_000_000 }] }]);
  expect(result?.evidence.reportableSegments?.source.docId).toBe('S100TEST');
});

test('説明文がない報告セグメントも、XBRLラベルと当期の事業別数値から符号付きで補完する', async () => {
  const prefix = 'jpcrp030000-asr_E00001-000_';
  const steel = `${prefix}SteelCanManufacturerReportableSegmentsMember`;
  const lease = `${prefix}RealEstateLeaseReportableSegmentsMember`;
  const lab = '<link:loc xlink:href="fixture.xsd#' + steel + '" xlink:label="loc_s"/>' +
    '<link:loc xlink:href="fixture.xsd#' + lease + '" xlink:label="loc_r"/>' +
    '<link:label xml:lang="ja" xlink:role="http://www.xbrl.org/2003/role/label" xlink:label="label_s">金属缶製造販売事業</link:label>' +
    '<link:label xml:lang="ja" xlink:role="http://www.xbrl.org/2003/role/label" xlink:label="label_r">不動産賃貸事業</link:label>' +
    '<link:labelArc xlink:from="loc_s" xlink:to="label_s"/>' +
    '<link:labelArc xlink:from="loc_r" xlink:to="label_r"/>';
  const csvRow = (fields: Partial<CsvRow>): CsvRow => ({
    elementId: 'jpcrp_cor:SalesToExternalCustomers', label: '外部顧客への売上高', contextId: '', relativePeriod: '当期',
    scope: '連結', periodType: '期間', unitId: 'JPY', unit: '円', value: '0', ...fields,
  });
  jest.mocked(parseEdinetCsv).mockReturnValue([
    csvRow({ contextId:'CurrentYearDuration', elementId:'jpcrp_cor:SegmentInformationTextBlock', value:'報告セグメントの利益は、営業利益ベースの数値です。' }),
    csvRow({ contextId: `CurrentYearDuration_${steel}`, value: '11278329000' }),
    csvRow({ contextId: `CurrentYearDuration_${steel}`, elementId: 'jpcrp_cor:SegmentProfitLoss', label: 'セグメント利益又は損失', value: '-391504000' }),
    csvRow({ contextId: `CurrentYearInstant_${steel}`, elementId: 'jpcrp_cor:SegmentAssets', label: 'セグメント資産', value: '8715360000' }),
    csvRow({ contextId: `CurrentYearDuration_${lease}`, value: '163917000' }),
    csvRow({ contextId: `CurrentYearDuration_${lease}`, elementId: 'jpcrp_cor:SegmentProfitLoss', label: 'セグメント利益又は損失', value: '83641000' }),
    csvRow({ contextId: `CurrentYearInstant_${lease}`, elementId: 'jpcrp_cor:SegmentAssets', label: 'セグメント資産', value: '561675000' }),
  ]);
  jest.mocked(downloadEdinetCsvZip).mockResolvedValue(Buffer.from('csv'));
  jest.mocked(downloadEdinetFilingZip).mockResolvedValue(Buffer.from('lab'));
  jest.mocked(readZipEntries).mockImplementation((zip) => zip.toString() === 'csv'
    ? [{ name: 'jpcrp030000-asr-fixture.csv', data: Buffer.from('csv') }]
    : [{ name: 'XBRL/PublicDoc/jpcrp030000-asr-fixture_lab.xml', data: Buffer.from(lab) }]);
  jest.mocked(decodeEdinetText).mockImplementation((data) => data.toString('utf8'));
  const result = await collectPublicData(snapshot, new AbortController().signal);
  expect(result?.evidence.reportableSegments?.names).toEqual(['金属缶製造販売事業', '不動産賃貸事業']);
  expect(result?.stage1Inputs?.segmentNames).toEqual(['金属缶製造販売事業', '不動産賃貸事業']);
  expect(result?.stage1Inputs?.segmentActuals).toEqual([
    { name: '金属缶製造販売事業', rows: [{ year: 2026, revenue: 11_278_329_000, operatingIncome: -391_504_000, totalAssets: 8_715_360_000 }] },
    { name: '不動産賃貸事業', rows: [{ year: 2026, revenue: 163_917_000, operatingIncome: 83_641_000, totalAssets: 561_675_000 }] },
  ]);
  expect(result?.evidence.notices).not.toContain('報告セグメントの名称を確認できませんでした。');
});

// S100YK2J, PDF text order reproduced with the relevant rows and captions only.
test('日本製罐型のPDFからCSVが読めない場合も、両年度・両事業の開示値を円単位で取り込む', async () => {
  jest.mocked(downloadEdinetCsvZip).mockRejectedValue(new Error('CSV unavailable'));
  jest.mocked(extractFacts).mockImplementationOnce(jest.requireActual('@/lib/autofill/xbrlFacts').extractFacts);
  jest.mocked(readFilingPdf).mockResolvedValue(`
３【事業の内容】
金属缶製造販売事業、不動産賃貸事業を行う。
４【関係会社の状況】
報告セグメントの利益は、営業利益ベースの数値です。
-- 72 of 97 --
（単位：千円）
報告セグメント
金属缶製造販売
事業 不動産賃貸事業 計
外部顧客への売上高 11,095,694 163,735 11,259,429 － 11,259,429
セグメント利益又は損
失（△） △624,312 83,578 △540,734 － △540,734
セグメント資産 8,892,813 504,506 9,397,320 3,569,343 12,966,663
【セグメント情報】
当社グループは、缶を製造販売する金属缶製造販売事業、建物を賃貸する不動産賃貸事業の二つを報告セグメントとしております。
３．報告セグメントごとの売上高、利益又は損失、資産、負債その他の項目の金額に関する情報及び収益の分解情報
前連結会計年度（自2024年４月１日 至2025年３月31日）
-- 73 of 97 --
（単位：千円）
報告セグメント
金属缶製造販売
事業 不動産賃貸事業 計
外部顧客への売上高 11,278,329 163,917 11,442,246 － 11,442,246
セグメント利益又は損
失（△） △391,504 83,641 △307,863 － △307,863
セグメント資産 8,715,360 561,675 9,277,035 3,698,839 12,975,874
減価償却費 340,347 39,831 380,179 － 380,179
当連結会計年度（自2025年４月１日 至2026年３月31日）
【関連情報】
`);
  const result = await collectPublicData({
    ...snapshot, segments: ['金属缶製造販売事業', '不動産賃貸事業'], needsSegmentData: true,
    actuals: [{ year: 2026, revenueMJPY: 11_442.246, operatingIncomeMJPY: -307.863 }],
  }, new AbortController().signal);
  expect(result?.evidence.business).toMatchObject({ source: { kind: 'EDINET' }, text: '金属缶製造販売事業、不動産賃貸事業を行う。' });
  expect(result?.stage1Inputs?.segmentActuals).toEqual([
    { name: '金属缶製造販売事業', summary: '缶を製造販売する事業。', rows: [
      { year: 2025, revenue: 11_095_694_000, operatingIncome: -624_312_000, totalAssets: 8_892_813_000 },
      { year: 2026, revenue: 11_278_329_000, operatingIncome: -391_504_000, totalAssets: 8_715_360_000, depreciation: 340_347_000 },
    ] },
    { name: '不動産賃貸事業', summary: '建物を賃貸する事業。', rows: [
      { year: 2025, revenue: 163_735_000, operatingIncome: 83_578_000, totalAssets: 504_506_000 },
      { year: 2026, revenue: 163_917_000, operatingIncome: 83_641_000, totalAssets: 561_675_000, depreciation: 39_831_000 },
    ] },
  ]);
});
