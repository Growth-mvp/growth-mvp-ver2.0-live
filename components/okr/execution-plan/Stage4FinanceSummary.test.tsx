/**
 * @jest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import { withBlankFinanceDrafts, type FinanceAnswersByKind } from '@/lib/stage4/planView/financeBridge';
import { newInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';
import { Stage4FinanceSummary } from './Stage4FinanceSummary';

function renderSummary(over: {
  answers?: FinanceAnswersByKind;
  saved?: FinanceEffect[];
  investments?: ExecutionHumanInvestment[];
  rows?: InvestmentRowDraft[];
} = {}) {
  render(
    <Stage4FinanceSummary
      drafts={withBlankFinanceDrafts([])}
      saved={over.saved ?? []}
      answers={over.answers ?? {}}
      investments={over.investments ?? []}
      rows={over.rows ?? []}
    />,
  );
}

const capexOneTime = (id: string, amount: number): ExecutionHumanInvestment => ({
  id,
  type: 'OTHER',
  name: `設備${id}`,
  amount,
  spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2027-03' },
});

describe('③財務効果の試算結果', () => {
  it('年額の売上・粗利益を、年額と分かる単位で示す（既存の計算の結果）', () => {
    renderSummary({
      answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 7_200_000, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03', costRatePct: 60 } },
    });
    expect(screen.getByLabelText('売上増加額').textContent).toBe('720万円（年額）');
    expect(screen.getByLabelText('粗利益増加額').textContent).toBe('288万円（年額）');
  });

  it('一回限りの効果は総額として示し、年額と混同しない', () => {
    renderSummary({
      answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000, amountBasis: 'TOTAL', startYm: '2027-04' } },
    });
    expect(screen.getByLabelText('売上増加額').textContent).toBe('100万円（一回限り・総額）');
  });

  it('入力していない効果は「未入力」、入力したが足りない効果は「未算定」と区別する', () => {
    renderSummary({ answers: { COST_REDUCTION: { costInputMode: 'RATE' } } });
    expect(screen.getByLabelText('コスト削減額').textContent).toBe('未算定');
    expect(screen.getByLabelText('売上増加額').textContent).toBe('未入力');
  });

  it('0円は計算結果として示し、未入力とは区別する', () => {
    renderSummary({
      answers: { COST_REDUCTION: { costInputMode: 'DIRECT', directAmountYen: 0, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' } },
    });
    expect(screen.getByLabelText('コスト削減額').textContent).toBe('0万円（年額）');
  });

  it('必要設備投資額は一時支出の合計を示し、継続支出は件数で示す（営業利益とは合算しない）', () => {
    const recurring: ExecutionHumanInvestment = {
      id: 'r',
      type: 'OTHER',
      name: '保守',
      amount: 1_000_000,
      spend: { category: 'CAPEX', recurrence: 'RECURRING', amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' },
    };
    renderSummary({ investments: [capexOneTime('a', 30_000_000), capexOneTime('b', 5_000_000), recurring] });
    const text = screen.getByLabelText('必要設備投資額').textContent ?? '';
    expect(text).toContain('3,500万円（一時支出の合計）');
    expect(text).toContain('継続支出1件（期間と金額基準で計上）');
  });

  it('入力中（未保存）の設備投資は、未保存として含めたと示す', () => {
    const row: InvestmentRowDraft = { ...newInvestmentRow('x', 'CAPEX'), name: '新しい装置', amount: '12000000', recurrence: 'ONE_TIME', paymentYm: '2027-05' };
    renderSummary({ rows: [row] });
    const text = screen.getByLabelText('必要設備投資額').textContent ?? '';
    expect(text).toContain('1,200万円（一時支出の合計）');
    expect(text).toContain('未保存1件を含む');
  });

  it('設備投資が無ければ「未入力」と示す', () => {
    renderSummary();
    expect(screen.getByLabelText('必要設備投資額').textContent).toBe('未入力');
  });

  it('各効果の状態（未保存・保存済み）を一覧に示す', () => {
    renderSummary({
      answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', directAmountYen: 7_200_000, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' } },
    });
    const states = within(screen.getByLabelText('財務効果の状態'));
    expect(states.getByText(/売上増加：未保存（入力を変更中）/)).toBeTruthy();
  });
});
