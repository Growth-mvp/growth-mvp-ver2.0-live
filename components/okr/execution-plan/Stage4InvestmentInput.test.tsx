/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';
import { newInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import { Stage4InvestmentInput } from './Stage4InvestmentInput';

const savedOpex: ExecutionHumanInvestment = {
  id: 'rec-opex',
  type: 'OTHER',
  name: '外注費',
  amount: 1200000,
  spend: { category: 'OPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-05', opexRelation: 'NOT_IN_PLAN' },
};

const savedCapex: ExecutionHumanInvestment = {
  id: 'rec-capex',
  type: 'OTHER',
  name: '検査装置',
  amount: 30000000,
  spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-09' },
};

const addCostSaved = {
  kind: 'COST_INCREASE',
  method: 'DIRECT_AMOUNT',
  directAmountYen: 6_000_000,
  amountBasis: 'ANNUAL',
  startYm: '2027-04',
  endYm: '2028-03',
  source: 'USER_INPUT',
  confirmed: true,
  confirmedAt: '2026-11-10T00:00:00.000Z',
  sourceNote: '第5章の参考試算',
} as FinanceEffect;

function renderInput(over: Partial<React.ComponentProps<typeof Stage4InvestmentInput>> = {}) {
  const onChange = jest.fn();
  const props = {
    saved: [] as ExecutionHumanInvestment[],
    rows: [] as InvestmentRowDraft[],
    writable: true,
    onChange,
    newRecordId: () => 'rec-new',
    ...over,
  };
  render(<Stage4InvestmentInput {...props} />);
  return { onChange };
}

const opexRow = (over: Partial<InvestmentRowDraft> = {}): InvestmentRowDraft => ({
  ...newInvestmentRow('rec-new', 'OPEX'),
  name: '人件費',
  amount: '500000',
  recurrence: 'ONE_TIME',
  paymentYm: '2026-06',
  ...over,
});

describe('Stage4InvestmentInput（②設備投資と追加経費）', () => {
  it('保存済みの明細を表示し、金額は万円で示す。編集で同じIDの入力行を開く', () => {
    const { onChange } = renderInput({ saved: [savedOpex] });
    expect(screen.getByText('外注費')).toBeTruthy();
    expect(screen.getByText('120万円')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '編集' }));
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ recordId: 'rec-opex', name: '外注費', category: 'OPEX', opexRelation: 'NOT_IN_PLAN' })]);
  });

  it('設備投資と追加経費は、それぞれの追加ボタンで区分を決めた行を作る', () => {
    const { onChange } = renderInput();
    fireEvent.click(screen.getByRole('button', { name: '＋設備投資を追加' }));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ recordId: 'rec-new', category: 'CAPEX', amount: '' })]);
    fireEvent.click(screen.getByRole('button', { name: '＋追加経費を追加' }));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ recordId: 'rec-new', category: 'OPEX', amount: '' })]);
  });

  it('設備投資と追加経費を別の見出しに分けて表示する', () => {
    renderInput({ saved: [savedCapex, savedOpex] });
    const capex = screen.getByLabelText('設備投資（CAPEX）');
    const opex = screen.getByLabelText('追加経費（OPEX）');
    expect(capex.textContent).toContain('検査装置');
    expect(opex.textContent).toContain('外注費');
    expect(capex.textContent).not.toContain('外注費');
  });

  it('金額は万円で入力すると、円の値として通知する（小数も使える）', () => {
    const { onChange } = renderInput({ rows: [opexRow()] });
    const input = screen.getByLabelText('追加経費の金額') as HTMLInputElement;
    expect(input.value).toBe('50');
    fireEvent.change(input, { target: { value: '12.5' } });
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ amount: '125000' })]);
  });

  it('金額を空にすると、0円ではなく未入力として保存しない', () => {
    const { onChange } = renderInput({ rows: [opexRow()] });
    fireEvent.change(screen.getByLabelText('追加経費の金額'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ amount: '' })]);
  });

  it('追加経費を選ぶと、利益計算に含めているかを先に聞き、未入力の理由を表示する', () => {
    renderInput({ rows: [opexRow()] });
    expect(screen.getByText('この費用は、先ほどの利益計算に含めていますか？')).toBeTruthy();
    expect(screen.getByText(/未入力のため保存されません：営業利益との関係/)).toBeTruthy();
  });

  it('「含めていない」を選ぶと、営業利益から差し引く旨を示す。含めている場合は差し引かない', () => {
    const { onChange } = renderInput({ rows: [opexRow()] });
    fireEvent.click(screen.getByLabelText('含めていない（STAGE6で営業利益から差し引く）'));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ opexRelation: 'NOT_IN_PLAN' })]);
  });

  it('既に含めている場合は、追加費用との関係の質問を出さない', () => {
    renderInput({ rows: [opexRow({ opexRelation: 'IN_PLAN' })], addCostConfirmed: true });
    expect(screen.queryByLabelText('投資・追加費用の追加費用との関係')).toBeNull();
  });

  it('確認済みの追加費用がある案件で「含めていない」を選んだときだけ、同じ費用・別の費用を聞く', () => {
    const { onChange } = renderInput({ rows: [opexRow({ opexRelation: 'NOT_IN_PLAN' })], addCostConfirmed: true });
    const select = screen.getByLabelText('投資・追加費用の追加費用との関係') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['', 'same', 'different']);
    fireEvent.change(select, { target: { value: 'same' } });
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ opexRelation: 'SAME_AS_ADD_COST' })]);
  });

  it('確認済みの追加費用がない案件では、同じ費用の質問を出さない', () => {
    renderInput({ rows: [opexRow({ opexRelation: 'NOT_IN_PLAN' })] });
    expect(screen.queryByLabelText('投資・追加費用の追加費用との関係')).toBeNull();
  });

  it('財務効果の追加費用と同じ費用は、ボタンで金額・時期を入れて「同じ費用」にできる', () => {
    const { onChange } = renderInput({ addCostConfirmed: true, addCostSaved });
    fireEvent.click(screen.getByRole('button', { name: '財務効果の追加費用と同じ費用を入れる' }));
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        category: 'OPEX',
        amount: '6000000',
        recurrence: 'RECURRING',
        startYm: '2027-04',
        endYm: '2028-03',
        amountBasis: 'ANNUAL',
        opexRelation: 'SAME_AS_ADD_COST',
      }),
    ]);
  });

  it('追加費用が確認済みでなければ、同じ費用のボタンを出さない', () => {
    renderInput({ addCostSaved });
    expect(screen.queryByRole('button', { name: '財務効果の追加費用と同じ費用を入れる' })).toBeNull();
  });

  it('CAPEXの一時支出は、金額基準と営業利益との関係を出さず、そろったことを示す', () => {
    renderInput({
      rows: [{ ...newInvestmentRow('rec-new', 'CAPEX'), name: '検査装置', amount: '3000', recurrence: 'ONE_TIME', paymentYm: '2026-09' }],
    });
    expect(screen.queryByText('この費用は、先ほどの利益計算に含めていますか？')).toBeNull();
    expect(screen.queryByLabelText('投資・追加費用の金額基準')).toBeNull();
    expect(screen.getByText('入力がそろいました。「計画を保存」で保存されます。')).toBeTruthy();
  });

  it('継続支出は、金額基準・開始年月・終了年月を入力できる', () => {
    const { onChange } = renderInput({ rows: [{ ...newInvestmentRow('rec-new', 'OPEX'), name: '保守', recurrence: 'RECURRING' }] });
    fireEvent.change(screen.getByLabelText('投資・追加費用の金額基準'), { target: { value: 'MONTHLY' } });
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ amountBasis: 'MONTHLY' })]);
  });

  it('保存済みの明細の削除は、削除予定にし、入力中の同じ明細の内容は捨てる（保存は「計画を保存」まで行わない）', () => {
    const onChange = jest.fn();
    const onChangeRemovals = jest.fn();
    const draft: InvestmentRowDraft = { ...newInvestmentRow('rec-opex', 'OPEX'), name: '編集中の名前' };
    render(
      <Stage4InvestmentInput
        saved={[savedOpex]}
        rows={[draft, newInvestmentRow('rec-other', 'CAPEX')]}
        writable
        onChange={onChange}
        onChangeRemovals={onChangeRemovals}
        newRecordId={() => 'rec-new'}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '削除' }));
    expect(onChangeRemovals).toHaveBeenCalledWith(['rec-opex']);
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ recordId: 'rec-other' })]);
  });

  it('削除予定の明細は「削除予定」と表示し、取り消すと予定から外す', () => {
    const onChangeRemovals = jest.fn();
    render(
      <Stage4InvestmentInput
        saved={[savedOpex]}
        rows={[]}
        writable
        pendingRemovals={['rec-opex']}
        onChange={jest.fn()}
        onChangeRemovals={onChangeRemovals}
        newRecordId={() => 'rec-new'}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('削除予定');
    expect(screen.getByText(/登録済みの月次実績は残り/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '削除' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取り消し' }));
    expect(onChangeRemovals).toHaveBeenCalledWith([]);
  });

  it('削除の処理が渡されていなければ、削除ボタンを出さない', () => {
    render(<Stage4InvestmentInput saved={[savedOpex]} rows={[]} writable onChange={jest.fn()} newRecordId={() => 'rec-new'} />);
    expect(screen.queryByRole('button', { name: '削除' })).toBeNull();
  });

  it('財務効果上の追加費用の欄は、②の先頭に表示する', () => {
    renderInput({ addCostSlot: <p>財務効果上の追加費用の欄</p> });
    expect(screen.getByText('財務効果上の追加費用の欄')).toBeTruthy();
  });

  it('書き込めない状態では入力を止め、理由を表示する', () => {
    renderInput({ writable: false, reasonNotWritable: '計画書を読み込んでいます。' });
    expect((screen.getByRole('button', { name: '＋設備投資を追加' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '＋追加経費を追加' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('計画書を読み込んでいます。')).toBeTruthy();
  });
});
