import { applyFinanceAnswers, financeItemsOf, financeKindChoiceOf, visibleEffectKindsOf, withBlankFinanceDrafts, type FinanceEffectDraft } from './financeBridge';
import type { FinanceEffect } from '@/types/strategy';

const aiRevenue: FinanceEffectDraft = {
  kind: 'REVENUE_UP',
  label: '売上増加（参考試算の売上）',
  fromAi: false,
  base: {
    kind: 'REVENUE_UP',
    method: 'FUNNEL',
    meetingsPerPeriod: 10,
    winRatePct: 30,
    averageDealYen: 20_000_000,
    amountBasis: 'ANNUAL',
    startYm: '2027-04',
    endYm: '2028-03',
    source: 'USER_INPUT',
    confirmed: false,
    sourceNote: '第5章の参考試算',
  },
};

const addCostDraft: FinanceEffectDraft = {
  kind: 'COST_INCREASE',
  label: '追加費用',
  fromAi: false,
  base: { kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 6_000_000, source: 'USER_INPUT', confirmed: false, sourceNote: '第5章の参考試算' },
};

const savedRevenue = (): FinanceEffect =>
  ({
    kind: 'REVENUE_UP',
    method: 'DIRECT_AMOUNT',
    directAmountYen: 7_200_000,
    amountBasis: 'ANNUAL',
    startYm: '2027-04',
    endYm: '2028-03',
    source: 'USER_INPUT',
    confirmed: true,
    confirmedAt: '2026-11-10T00:00:00.000Z',
    sourceNote: '第5章の参考試算',
    revenueKind: 'PAID_DEVELOPMENT',
  }) as FinanceEffect;

describe('入力する効果の種類の初期提案', () => {
  it('参考試算や保存済みの効果がある種類を提案する', () => {
    expect(financeKindChoiceOf([aiRevenue], [])).toBe('REVENUE');
    expect(financeKindChoiceOf(withBlankFinanceDrafts([aiRevenue]), [])).toBe('REVENUE');
    expect(financeKindChoiceOf(withBlankFinanceDrafts([]), [savedRevenue()])).toBe('REVENUE');
  });

  it('何も無ければ未選択にする（空の草案だけでは提案しない）', () => {
    expect(financeKindChoiceOf(withBlankFinanceDrafts([]), [])).toBeNull();
  });

  it('売上とコストの両方があれば両方を提案する', () => {
    const cost: FinanceEffectDraft = { kind: 'COST_REDUCTION', label: '削減', fromAi: false, base: { kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000, source: 'USER_INPUT', confirmed: false, sourceNote: 'x' } };
    expect(financeKindChoiceOf([aiRevenue, cost], [])).toBe('BOTH');
  });
});

describe('種類を切り替えても既存のデータを失わない', () => {
  it('「算定しない」を選んでも、保存済みや入力中の効果の欄は残す', () => {
    expect(visibleEffectKindsOf({ choice: 'NONE', saved: [savedRevenue()], answers: {} })).toEqual(['REVENUE_UP']);
    expect(visibleEffectKindsOf({ choice: 'NONE', saved: [], answers: { COST_REDUCTION: { costInputMode: 'DIRECT' } } })).toEqual(['COST_REDUCTION']);
    expect(visibleEffectKindsOf({ choice: 'NONE', saved: [], answers: {} })).toEqual([]);
  });

  it('選んだ種類の欄を出す', () => {
    expect(visibleEffectKindsOf({ choice: 'COST', saved: [], answers: {} })).toEqual(['COST_REDUCTION']);
    expect(visibleEffectKindsOf({ choice: 'BOTH', saved: [], answers: {} })).toEqual(['REVENUE_UP', 'COST_REDUCTION']);
  });
});

describe('追加費用の金額の反映', () => {
  it('追加費用の入力金額を円のまま効果に反映する（空欄は未入力のまま）', () => {
    expect(applyFinanceAnswers(addCostDraft, { directAmountYen: 2_500_000 }).directAmountYen).toBe(2_500_000);
    expect(applyFinanceAnswers(addCostDraft, { directAmountYen: undefined }).directAmountYen).toBeUndefined();
  });
});

describe('表示状態（AI参考試算・未保存・未算定・保存済み・STAGE6反映済み）', () => {
  it('入力も保存もない空の草案は「未入力」', () => {
    const [item] = financeItemsOf({ drafts: withBlankFinanceDrafts([]).filter((d) => d.kind === 'REVENUE_UP'), saved: [], answers: {} });
    expect(item.state).toBe('NOT_SET');
    expect(item.effect).toBeUndefined();
  });

  it('参考試算の値は「参考試算（未保存）」', () => {
    const [item] = financeItemsOf({ drafts: [aiRevenue], saved: [], answers: {} });
    expect(item.state).toBe('AI_REFERENCE');
    expect(item.result?.annualRevenueYen).toBe(60_000_000);
  });

  it('入力を変えたものは「未保存」', () => {
    const [item] = financeItemsOf({ drafts: [aiRevenue], saved: [], answers: { REVENUE_UP: { directAmountYen: 1_000_000 } } });
    expect(item.state).toBe('UNSAVED');
  });

  it('保存済みで確認が済んだものは「STAGE6反映済み」、変えると「未保存」', () => {
    const [same] = financeItemsOf({ drafts: [aiRevenue], saved: [savedRevenue()], answers: {} });
    expect(same.state).toBe('STAGE6');
    const [changed] = financeItemsOf({ drafts: [aiRevenue], saved: [savedRevenue()], answers: { REVENUE_UP: { directAmountYen: 1_000_000 } } });
    expect(changed.state).toBe('UNSAVED');
  });

  it('計算に足りない入力は「未算定」と理由を示し、0円とは区別する', () => {
    const [incomplete] = financeItemsOf({
      drafts: withBlankFinanceDrafts([]).filter((d) => d.kind === 'COST_REDUCTION'),
      saved: [],
      answers: { COST_REDUCTION: { costInputMode: 'RATE' } },
    });
    expect(incomplete.result?.annualYen).toBeUndefined();
    expect(incomplete.reasons.length).toBeGreaterThan(0);
    const [zero] = financeItemsOf({
      drafts: withBlankFinanceDrafts([]).filter((d) => d.kind === 'COST_REDUCTION'),
      saved: [],
      answers: { COST_REDUCTION: { costInputMode: 'DIRECT', directAmountYen: 0, startYm: '2027-04', endYm: '2028-03' } },
    });
    expect(zero.result?.annualYen).toBe(0);
  });

  it('保存済みで重複の可能性がある効果は「計上保留」と示す', () => {
    const [item] = financeItemsOf({
      drafts: [aiRevenue],
      saved: [{ ...savedRevenue(), confirmed: false }],
      answers: {},
      overlapOf: () => [{ deptName: '企画部', projectTitle: '工程B', holding: true, reason: '対象範囲が同じです' } as never],
    });
    expect(item.state).toBe('HELD');
  });
});
