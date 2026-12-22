/** @jest-environment node */
import { applyStage1Inputs } from './applyStage1';
import type { Snapshot } from './schema';

const snapshot: Snapshot = {
  companyName: 'ＮＧＫ株式会社',
  revision: 'a'.repeat(64),
  baseRevision: 3,
  asOfMonth: '2026-12',
  industry: '', business: '', customerSegment: '', segments: [],
  principles: { mission: '', vision: '', values: '', ceoIntent: '' },
  targets: [], actuals: [], registeredIssues: [], missing: [],
  indicators: { operatingMarginPct: null, revenueCagrPct: null, roicPct: null },
  departments: [{ id: 'company-wide', name: '全社', basis: 'proposed', mission: '', existingProjects: [] }],
  publicData: {
    companyName: 'ＮＧＫ株式会社', financials: null, notices: [],
    business: { text: 'セラミック製品の製造・販売', source: { kind: 'EDINET', docId: 'S100YF7M', periodEnd: '2026-03-31' } },
  },
  stage1Inputs: {
    fiscalYearEnd: '3', ticker: '5333', isListed: true, industry: '製造業', location: '愛知県名古屋市',
    employees: 5000, segmentNames: ['エンバイロメント事業', 'デジタルソサエティ事業'],
    pl: [{ year: 2026, revenue: 670_125_000_000, operatingIncome: 94_997_000_000 }],
    bs: [{ year: 2026, totalAssets: 920_000_000_000, netAssets: 650_000_000_000 }],
  },
};

type State = Parameters<typeof applyStage1Inputs>[0];

function makeState(overrides: Partial<State> = {}) {
  return {
    companyName: 'NGK株式会社', revision: 3, financePL: [{ year: 2025 }], financeSummary: [{ year: 2025 }] as unknown as State['financeSummary'],
    setProfile: jest.fn(), setFinancePL: jest.fn(), setFinanceBS: jest.fn(), setFinanceSummary: jest.fn(), setSegmentPL: jest.fn(), setSegmentBS: jest.fn(),
    ...overrides,
  };
}

test('空のSTAGE1に企業プロフィール、事業区分、円建ての全社PL・BSを入力する', () => {
  const current = makeState();
  expect(applyStage1Inputs(current, snapshot)).toBe('applied');
  expect(current.setProfile).toHaveBeenCalledWith({
    businessContent: 'セラミック製品の製造・販売', fiscalYearEnd: '3', ticker: '5333', isListed: true,
    industry: '製造業', location: '愛知県名古屋市', employees: '5000',
    businessSegments: [
      { name: 'エンバイロメント事業', id: expect.any(String) },
      { name: 'デジタルソサエティ事業', id: expect.any(String) },
    ],
  });
  const expectedPL = [{ year: 2025 }, { year: 2026, revenue: 670_125_000_000, operatingIncome: 94_997_000_000 }];
  expect(current.setFinancePL).toHaveBeenCalledWith(expectedPL);
  expect(current.setFinanceSummary).toHaveBeenCalledWith(expectedPL);
  expect(current.setFinanceBS).toHaveBeenCalledWith(snapshot.stage1Inputs?.bs);
});

test('既存の事業情報・事業区分・財務の入力値は維持する。ゼロも入力値として扱う', () => {
  const current = makeState({
    businessContent: '既存の説明', businessSegments: [{ id: 'segment-a', name: '登録済み事業' }],
    location: '登録済み住所', fiscalYearEnd: '12', industry: '登録済み業種',
    financePL: [{ year: 2026, revenue: 0, grossProfit: 90 }],
    financeSummary: [{ year: 2026, business_unit: '既存集計', revenue: 123, operating_income: 12,
      operating_margin_pct: 9.76, revenue_share_pct: 100 }],
    financeBS: [{ year: 2026, totalAssets: 200, equity: 27 }],
  });
  expect(applyStage1Inputs(current, snapshot)).toBe('applied');
  expect(current.setProfile).toHaveBeenCalledWith({ employees: '5000', isListed: true, ticker: '5333' });
  expect(current.setFinancePL).toHaveBeenCalledWith([{ year: 2026, revenue: 0, operatingIncome: 94_997_000_000, grossProfit: 90 }]);
  expect(current.setFinanceBS).toHaveBeenCalledWith([{ year: 2026, totalAssets: 200, equity: 27, netAssets: 650_000_000_000 }]);
  expect(current.setFinanceSummary).not.toHaveBeenCalled();
});

test.each([
  { companyName: '別法人株式会社' },
  { ticker: '9999' },
  { revision: 4 },
])('対象企業や元データが変わった場合は入力しない（%j）', (overrides) => {
  const current = makeState(overrides);
  expect(applyStage1Inputs(current, snapshot)).toBe('source_changed');
  expect(current.setProfile).not.toHaveBeenCalled();
  expect(current.setFinancePL).not.toHaveBeenCalled();
  expect(current.setFinanceBS).not.toHaveBeenCalled();
});

test('登録済み企業情報・全社財務を残したまま報告セグメントと円建ての事業別PLを補う', () => {
  const current = makeState({
    companyName: 'ＮＧＫ株式会社', businessContent: '既存説明',
    financePL: [{ year: 2026, revenue: 670_125_000_000 }],
  });
  const input: Snapshot = {
    ...snapshot,
    stage1Inputs: {
      segmentNames: ['エンバイロメント事業'],
      segmentActuals: [{ name: 'エンバイロメント事業', rows: [{ year: 2026, revenue: 399_469_000_000, operatingIncome: 68_617_000_000 }] }],
    },
  };
  expect(applyStage1Inputs(current, input)).toBe('applied');
  expect(current.setProfile).toHaveBeenCalledWith({ businessSegments: [
    { id: expect.any(String), name: 'エンバイロメント事業', revenue: 399469, profit: 68617 },
  ] });
  expect(current.setSegmentPL).toHaveBeenCalledWith(
    { エンバイロメント事業: [{ year: 2026, revenue: 399_469_000_000, operatingIncome: 68_617_000_000 }] },
    ['エンバイロメント事業'],
  );
  expect(current.setFinancePL).not.toHaveBeenCalled();
});

test('既存セグメントの名称と手入力の売上高を維持し、照合できた空欄だけを補う', () => {
  const current = makeState({
    businessContent: '既存説明',
    businessSegments: [{ id: 'existing', name: 'エネルギー＆インダストリー事業' }],
    segmentPL: { 'エネルギー＆インダストリー事業': [{ year: 2026, revenue: 55 }] },
  });
  expect(applyStage1Inputs(current, {
    ...snapshot,
    stage1Inputs: { segmentActuals: [{ name: 'エネルギー&インダストリー事業', rows: [{ year: 2026, revenue: 77, operatingIncome: 9 }] }] },
  })).toBe('applied');
  expect(current.setProfile).not.toHaveBeenCalled();
  expect(current.setSegmentPL).toHaveBeenCalledWith(
    { 'エネルギー＆インダストリー事業': [{ year: 2026, revenue: 55, operatingIncome: 9 }] },
    ['エネルギー＆インダストリー事業'],
  );
});

test('既存セグメントIDを保ったまま概要とセグメント資産を入力する', () => {
  const current = makeState({
    businessSegments: [{ id: 'existing', name: '環境事業' }],
    segmentBS: { 環境事業: [{ year: 2026, ar: 100 }] },
  });
  expect(applyStage1Inputs(current, {
    ...snapshot,
    stage1Inputs: { segmentActuals: [{
      name: '環境事業', summary: '自動車部品の製造と販売。',
      rows: [{ year: 2026, totalAssets: 539_162_000_000 }],
    }] },
  })).toBe('applied');
  expect(current.setProfile).toHaveBeenCalledWith(expect.objectContaining({
    businessSegments: [{ id: 'existing', name: '環境事業', summary: '自動車部品の製造と販売。' }],
  }));
  expect(current.setSegmentBS).toHaveBeenCalledWith(
    { 環境事業: [{ year: 2026, ar: 100, totalAssets: 539_162_000_000 }] }, ['環境事業'],
  );
});
