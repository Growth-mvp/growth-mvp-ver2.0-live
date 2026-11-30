/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { withBlankFinanceDrafts, type FinanceAnswersByKind, type FinanceKindChoice } from '@/lib/stage4/planView/financeBridge';
import { newInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';
import { capexOf, Stage4FinanceSummary } from './Stage4FinanceSummary';

function renderSummary(
  over: {
    answers?: FinanceAnswersByKind;
    saved?: FinanceEffect[];
    investments?: ExecutionHumanInvestment[];
    rows?: InvestmentRowDraft[];
    pendingRemovals?: string[];
    choice?: FinanceKindChoice | null;
  } = {},
) {
  return render(
    <Stage4FinanceSummary
      drafts={withBlankFinanceDrafts([])}
      saved={over.saved ?? []}
      answers={over.answers ?? {}}
      investments={over.investments ?? []}
      rows={over.rows ?? []}
      pendingRemovals={over.pendingRemovals ?? []}
      choice={over.choice ?? null}
    />,
  );
}

const capex = (id: string, amount: number, name = `設備${id}`): ExecutionHumanInvestment => ({
  id,
  type: 'OTHER',
  name,
  amount,
  spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2027-03' },
});

const capexRow = (id: string, amount: string, name = `設備${id}`): InvestmentRowDraft => ({
  ...newInvestmentRow(id, 'CAPEX'),
  name,
  amount,
  recurrence: 'ONE_TIME',
  paymentYm: '2027-03',
});

describe('③財務効果の試算結果：入力した効果だけを出す', () => {
  it('年額の売上・粗利益を、年額と分かる単位で示す（既存の計算の結果）', () => {
    renderSummary({
      choice: 'REVENUE',
      answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 7_200_000, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03', costRatePct: 60 } },
    });
    expect(screen.getByLabelText('売上増加額').textContent).toBe('720万円（年額）');
    expect(screen.getByLabelText('粗利益増加額').textContent).toBe('288万円（年額）');
  });

  it('一回限りの効果は総額として示し、年額と混同しない', () => {
    renderSummary({
      choice: 'REVENUE',
      answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000, amountBasis: 'TOTAL', startYm: '2027-04' } },
    });
    expect(screen.getByLabelText('売上増加額').textContent).toBe('100万円（一回限り・総額）');
  });

  it('入力したが足りない効果は「未算定」と示す', () => {
    renderSummary({ choice: 'COST', answers: { COST_REDUCTION: { costInputMode: 'RATE' } } });
    expect(screen.getByLabelText('コスト削減額').textContent).toBe('未算定');
  });

  it('0円は計算結果として示し、未算定とは区別する', () => {
    renderSummary({
      choice: 'COST',
      answers: { COST_REDUCTION: { costInputMode: 'DIRECT', directAmountYen: 0, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' } },
    });
    expect(screen.getByLabelText('コスト削減額').textContent).toBe('0万円（年額）');
  });

  it('選んでいない・入力していない効果は表示しない', () => {
    renderSummary({ choice: 'REVENUE', answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000 } } });
    expect(screen.queryByLabelText('コスト削減額')).toBeNull();
    expect(screen.queryByLabelText('追加費用')).toBeNull();
  });

  it('何も入力していなければ、試算結果の代わりに案内を出す', () => {
    renderSummary();
    expect(screen.getByText('①や②を入力すると、ここに試算結果が表示されます。')).toBeTruthy();
    expect(screen.queryByLabelText('必要設備投資額')).toBeNull();
  });

  it('保存済みの効果は、種類を「算定しない」にしても試算に残す（隠さない）', () => {
    const saved = [
      {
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
      },
    ] as FinanceEffect[];
    renderSummary({ saved, choice: null });
    expect(screen.getByLabelText('売上増加額').textContent).toBe('720万円（年額）');
  });
});

describe('③必要設備投資額：同じ明細を二重に数えない', () => {
  it('新規追加の行は、保存前の額として加える', () => {
    renderSummary({ rows: [capexRow('x', '12000000', '新しい装置')] });
    const text = screen.getByLabelText('必要設備投資額').textContent ?? '';
    expect(text).toContain('1,200万円（一時支出の合計）');
    expect(text).toContain('未保存1件を含む');
  });

  it('保存済みの明細を編集中は、同じIDの入力行で置き換えて数える（二重にしない）', () => {
    renderSummary({ investments: [capex('a', 30_000_000)], rows: [capexRow('a', '40000000')] });
    const text = screen.getByLabelText('必要設備投資額').textContent ?? '';
    expect(text).toContain('4,000万円（一時支出の合計）');
    expect(text).not.toContain('7,000万円');
    expect(text).not.toContain('未保存');
  });

  it('削除予定の明細は試算から外す', () => {
    renderSummary({ investments: [capex('a', 30_000_000), capex('b', 5_000_000)], pendingRemovals: ['b'] });
    expect(screen.getByLabelText('必要設備投資額').textContent).toContain('3,000万円（一時支出の合計）');
  });

  it('削除予定を取り消すと、試算に戻る', () => {
    renderSummary({ investments: [capex('a', 30_000_000), capex('b', 5_000_000)], pendingRemovals: [] });
    expect(screen.getByLabelText('必要設備投資額').textContent).toContain('3,500万円（一時支出の合計）');
  });

  it('未入力の行は含めず、含めていないことを示す', () => {
    renderSummary({ investments: [capex('a', 30_000_000)], rows: [{ ...capexRow('n', ''), name: '' }] });
    expect(screen.getByLabelText('必要設備投資額').textContent).toContain('3,000万円（一時支出の合計）');
    expect(screen.getByText('未入力の設備投資1件は含めていません。')).toBeTruthy();
  });

  it('継続支出は件数として示し、金額は合算しない', () => {
    const recurring: ExecutionHumanInvestment = {
      id: 'r',
      type: 'OTHER',
      name: '保守',
      amount: 1_000_000,
      spend: { category: 'CAPEX', recurrence: 'RECURRING', amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' },
    };
    renderSummary({ investments: [capex('a', 30_000_000), recurring] });
    const text = screen.getByLabelText('必要設備投資額').textContent ?? '';
    expect(text).toContain('3,000万円（一時支出の合計）');
    expect(text).toContain('継続支出1件（期間と金額基準で計上）');
  });

  it('設備投資が無ければ、設備投資の行は出さない', () => {
    renderSummary({ investments: [] });
    expect(screen.queryByLabelText('必要設備投資額')).toBeNull();
  });

  it('capexOf は、保存・編集・削除予定・未入力を区別して集計する', () => {
    const summary = capexOf([capex('a', 1_000), capex('b', 2_000)], [capexRow('a', '5000'), { ...capexRow('c', ''), name: '' }], ['b']);
    expect(summary).toEqual(
      expect.objectContaining({ oneTimeTotal: 5_000, oneTimeCount: 1, unsavedCount: 0, incompleteCount: 1, removedCount: 1 }),
    );
  });
});
