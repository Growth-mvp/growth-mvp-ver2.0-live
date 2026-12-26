import { buildBusinessPortfolio, isGeneratedPortfolio, portfolioForStrategy, resolvePortfolioForStrategy } from './businessPortfolio';

const SEGMENTS = [
  { id: 'seg-1', name: '製造事業' },
  { id: 'seg-2', name: 'フィットネス' },
];

describe('事業ポートフォリオの生成（事業セグメントから）', () => {
  it('事業ごとに単位を作り、単位の ID は事業名にする', () => {
    const p = buildBusinessPortfolio({ segments: SEGMENTS });
    expect(p?.units.map((u) => [u.id, u.name])).toEqual([
      ['製造事業', '製造事業'],
      ['フィットネス', 'フィットネス'],
    ]);
    expect(p).toMatchObject({ unitType: 'business', periodLabel: '期間未確認', currency: 'JPY' });
  });

  it('事業がなければ、ポートフォリオは作らない', () => {
    expect(buildBusinessPortfolio({ segments: [] })).toBeNull();
  });

  it('分析の値がない事業は、既存の値を残す（他の事業の値を失わない）', () => {
    const fallback = buildBusinessPortfolio({ segments: SEGMENTS });
    const withValues = fallback && {
      ...fallback,
      units: fallback.units.map((u) => (u.name === '製造事業' ? { ...u, growthRate: 7, profitMargin: 12 } : u)),
    };
    const p = buildBusinessPortfolio({ segments: [SEGMENTS[0]], fallback: withValues });
    expect(p?.units[0]).toMatchObject({ name: '製造事業', growthRate: 7, profitMargin: 12 });
  });
});

describe('自動生成のポートフォリオかどうかの判定', () => {
  it('生成処理の出力そのものは、自動生成と判定する', () => {
    const p = buildBusinessPortfolio({ segments: SEGMENTS });
    expect(isGeneratedPortfolio(p, ['製造事業', 'フィットネス'])).toBe(true);
  });

  it('生成の設定値と違うもの、事業に対応しない単位は、自動生成と判定しない（安全側）', () => {
    const p = buildBusinessPortfolio({ segments: SEGMENTS });
    expect(isGeneratedPortfolio({ ...p!, threshold: { growthBaseline: 5, profitBaseline: 0 } }, ['製造事業', 'フィットネス'])).toBe(false);
    expect(isGeneratedPortfolio({ ...p!, units: [{ ...p!.units[0], name: '別名', id: '別名' }] }, ['製造事業', 'フィットネス'])).toBe(false);
  });
});

test('旧版で均等配分された50％は使わず、同年度の登録全社PLを分母に再計算する', () => {
  const segments = [{ id: 'can', name: '金属缶' }, { id: 'rent', name: '不動産賃貸' }];
  const legacy = { ...buildBusinessPortfolio({ segments })!, periodLabel: 'FY2025' };
  legacy.units = legacy.units.map((unit) => ({ ...unit, revenueShare: 50 }));
  expect(portfolioForStrategy(legacy)).toMatchObject({ units: [{ name: '金属缶' }, { name: '不動産賃貸' }] });
  expect(JSON.stringify(portfolioForStrategy(legacy))).not.toContain('revenueShare');
  const state = {
    businessSegments: segments, businessPortfolio: legacy,
    financePL: [{ year: 2026, revenue: 11442246000 }, { year: 2025, revenue: 11259429000 }],
    segmentPL: {
      金属缶: [{ year: 2026, revenue: 11278329000 }],
      不動産賃貸: [{ year: 2026, revenue: 163917000 }, { year: 2025, revenue: 163735000 }],
    },
    financeUnitConfirmed: { pl: [2026], segmentPL: ['can', 'rent'] },
  };
  const current = resolvePortfolioForStrategy(state);
  expect(current?.periodLabel).toBe('FY2026');
  expect(current?.units.map(({ revenueShare }) => revenueShare)).toEqual([98.57, 1.43]);
  expect(portfolioForStrategy(current)).toMatchObject({ units: [{ fiscalYear: 2026 }, { fiscalYear: 2026, revenueShare: 1.43 }] });
  const unconfirmed = resolvePortfolioForStrategy({ ...state, financeUnitConfirmed: { pl: [2025], segmentPL: ['rent'] } });
  expect(JSON.stringify(portfolioForStrategy(unconfirmed))).not.toContain('revenueShare');
});
