/** @jest-environment node */
import { applyPolicy, mergePolicy, type Policy } from './management';
import { collectSite, siteUrl } from './officialSite';
import { directPolicy } from './understand';
import { approvedEvidence } from './approvedEvidence';
import type { StrategyState } from '@/store/strategyStore';
import { buildDocumentCandidate } from './publicCandidate';
import { mergeIntake } from './mergeIntake';
import { parseCSVTables, parseExcel } from '@/utils/stage1/importers/excelCsvImporter';
import { buildCandidatesFromTable } from '@/utils/stage1/importers/candidateBuilder';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';

test('原文優先・既存値とゼロの維持・本人の発言や12問は生成しない', () => {
  const official = directPolicy([
    { ref: '計画 P2', text: 'Mission: 電力の安定供給\nVision: 地域に根差す\n2030年度 連結 営業利益目標 500百万円' },
  ]);
  expect(official.targets[0]).toMatchObject({ base: 500, dueYear: 2030, scope: '連結', label: '営業利益' });
  const draft: Policy = {
    entries: [
      { key: 'vision', kind: 'AI提案', text: '仮案', source: '資料' },
      { key: 'strength', kind: 'AI提案', text: '安定的な保守収入', basis: '定期保守契約', source: '資料' },
      { key: 'ceoIntent', kind: '要確認', text: '要照合', source: '資料' },
    ],
    targets: [],
  };
  const data = {
    mission: '自分で編集',
    companyTargets: [{ label: '営業利益', base: 0 }],
    setCompanyTargets: jest.fn(),
    setMVV: jest.fn(),
    setSWOT: jest.fn(),
  };
  expect(applyPolicy(data as unknown as StrategyState, mergePolicy(draft, official))).toBe(true);
  expect(data.setMVV).toHaveBeenCalledWith({ vision: '地域に根差す' });
  expect(data.setSWOT).toHaveBeenCalledWith({ strength: expect.stringContaining('根拠：定期保守契約') });
  expect(data.setCompanyTargets).not.toHaveBeenCalled();
});
test('明示的な非開示を原文として反映せず、理念と方針を一緒に残す', () => {
  const parsed = directPolicy([
    { ref: '公開資料', text: 'Mission: 非開示\n経営理念: 暮らしを支える\n経営方針: 長期供給を続ける' },
  ]);
  const setMVV = jest.fn();
  applyPolicy({ setMVV } as unknown as StrategyState, parsed);
  expect(setMVV).toHaveBeenCalledWith({ thought: '暮らしを支える\n長期供給を続ける' });
});
test.each([
  'http://a.example/',
  'https://127.0.0.1/',
  'https://[::1]/',
  'https://user@a.example/',
  'https://a.example:8080/',
  'https://a.example/?token=test',
])('URL拒否 %s', (url) => expect(() => siteUrl(url)).toThrow());
test('第三者リンクと本文中の他社名で本人照合を通さない', async () => {
  const load = jest.fn(
    async () =>
      '<table><tr><th>商号</th><td>株式会社乙社</td></tr></table><p>株式会社甲社</p><a href="https://other.example/about">会社概要</a>',
  );
  expect(await collectSite('甲社', 'https://a.example', new AbortController().signal, load)).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});
test('承認して変更された値にだけ取込元を残し、連結と単体・他社を混ぜない', () => {
  const make = (name: string, source: string, fields: Record<string, number>) => {
    const built = buildDocumentCandidate({
      profiles: [{ companyName: { value: name, where: source } }],
      candidates: [{ kind: 'companyPL', fields, year: 2026, sheetUnit: '千円', source, confidence: 1 }],
      fetchedAt: 'today',
    });
    if (built.status !== 'FOUND') throw Error();
    return built.candidate;
  };
  const result = mergeIntake(
    make('甲社', '連結', { revenue: 100, interest: 8 }),
    make('甲社', '単体', { sga: 5 }),
    make('乙社', '連結', { tax: 2 }),
  );
  const row = result.finance[0];
  expect([row.tax, row.sga]).toEqual([undefined, undefined]);
  const before = { financePL: [{ year: 2026, interest: 0 }] };
  const after = { financePL: [{ year: 2026, interest: 0, revenue: 100000 }] };
  expect(Object.values(approvedEvidence(result, before, after))).toEqual([
    expect.objectContaining({ raw: 100, unit: '千円', ref: '連結' }),
  ]);
});
test('縦持ち英語CSVと複数シート。赤字・ゼロ・空白を区別し見込みを除外', () => {
  const csv = 'Year,Segment,Revenue,Operating Income,Forecast Sales\n2026,缶,11442,△307,13000\n2025,缶,0,,14000';
  const rows = parseCSVTables(csv).flatMap(buildCandidatesFromTable);
  expect(rows.find((r) => r.year === 2026)).toMatchObject({
    segmentName: '缶',
    fields: { revenue: 11442, operatingIncome: -307 },
  });
  expect(rows.find((r) => r.year === 2025)?.fields).toEqual({ revenue: 0 });
  const book = XLSX.utils.book_new();
  for (const name of ['連結PL（単位：百万円）', '予算PL'])
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['項目', '2025年', '2026年', '2027年予想'],
        ['売上高', 11259, 11442, 15000],
        ['営業利益', -540, -307, 500],
      ]),
      name,
    );
  const annual = parseExcel(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })).flatMap(buildCandidatesFromTable);
  expect(annual.map((r) => r.year)).toEqual([2025, 2026]);
  expect(annual[1]).toMatchObject({ sheetUnit: '百万円', fields: { revenue: 11442, operatingIncome: -307 } });
});

test('標準Excelの純資産合計を表示し、別の純資産行も照合対象に残す', () => {
  const rows = parseExcel(readFileSync('test-files/test-05-all-sheets.xlsx')).flatMap(buildCandidatesFromTable);
  const bs = rows.filter((r) => r.year === 2024 && r.kind === 'companyBS');
  expect(bs.map((r) => r.fields.netAssets)).toEqual([1840, 1400]);
  expect(bs[0].fieldRefs?.netAssets).toContain('純資産合計');
  expect(rows.filter((r) => r.kind === 'segmentBS' && r.year === 2024).map((r) => r.fields.totalAssets)).toEqual([
    1400, 1240,
  ]);
});

test('事業別PLとBSの矛盾を保留し、別項目・別年度と同額の単位違いを維持する', () => {
  const from = (file: string, name: string, unit: string, revenue: number, assets: number) => {
    const result = buildDocumentCandidate({
      profiles: [{ companyName: { value: '試験工業', where: file } }],
      fetchedAt: 'today',
      candidates: [
        { kind: 'segmentPL', year: 2026, fields: { revenue, operatingIncome: 0 } },
        { kind: 'segmentPL', year: 2025, fields: { revenue: 0 } },
        { kind: 'segmentBS', year: 2026, fields: { totalAssets: assets, inventory: 0 } },
      ].map((row) => ({
        ...row,
        kind: row.kind as 'segmentPL' | 'segmentBS',
        segmentName: name,
        source: file,
        sheetUnit: unit,
        confidence: 0.7,
      })),
    });
    if (result.status !== 'FOUND') throw Error();
    return result.candidate;
  };
  const a = from('有報.pdf', 'Ａ事業', '千円', 1000, 8000);
  const b = from('月次.xlsx', 'A事業', '百万円', 3, 7);
  const c = from('照合.csv', 'A事業', '円', 1000000, 8000000);
  expect(mergeIntake(a, c).segments?.items[0].sales).toBe(1000000);
  const merged = mergeIntake(a, b, c);
  expect(merged.segments?.items[0].byYear).toEqual([
    { year: 2025, sales: 0 },
    { year: 2026, operatingIncome: 0 },
  ]);
  expect(merged.segments?.items[0].sales).toBeUndefined();
  expect(merged.segmentBS?.[0].byYear).toEqual([{ year: 2026, inventory: 0 }]);
  expect(merged.segmentConflicts).toEqual([
    expect.objectContaining({ field: 'revenue', amounts: [1000000, 3000000], refs: ['有報.pdf', '月次.xlsx'] }),
    expect.objectContaining({ field: 'totalAssets', amounts: [8000000, 7000000], refs: ['有報.pdf', '月次.xlsx'] }),
  ]);
  const retried = mergeIntake(merged, c);
  expect(retried.segments?.items[0].sales).toBeUndefined();
  expect(retried.segmentBS?.[0].byYear[0].totalAssets).toBeUndefined();
});
