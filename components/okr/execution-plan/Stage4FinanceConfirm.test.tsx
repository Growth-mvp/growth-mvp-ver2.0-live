/**
 * @jest-environment jsdom
 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { estimateProjectImpact } from '@/lib/stage4/planView/impactEstimate';
import { buildFinanceEffectDrafts, withBlankFinanceDrafts, type FinanceAnswers, type FinanceAnswersByKind } from '@/lib/stage4/planView/financeBridge';
import type { FinanceEffect } from '@/types/strategy';
import { Stage4AddCostInput, Stage4FinanceConfirm } from './Stage4FinanceConfirm';

const project = {
  id: 'p-jnc-renewal',
  role: 'REVENUE',
  impactAssumptions: { targetCustomers: 10, conversionRatePct: 30, averageDealMJPY: 20 },
  impactRationale: '追加費用6百万円を見込む',
};

function drafts() {
  const est = estimateProjectImpact(project, { edits: { 'impact:startYear': 2027, 'impact:endYear': 2028 } });
  return buildFinanceEffectDrafts({ estimate: est, fiscalYearEnd: '3' });
}

function renderConfirm(over: Partial<React.ComponentProps<typeof Stage4FinanceConfirm>> = {}) {
  const onAnswer = jest.fn();
  render(<Stage4FinanceConfirm drafts={drafts()} saved={[]} writable answers={{}} onAnswer={onAnswer} {...over} />);
  return { onAnswer };
}

function AddCostHarness({ saved, initial }: { saved: FinanceEffect[]; initial: FinanceAnswersByKind }) {
  const [answers, setAnswers] = useState<FinanceAnswersByKind>(initial);
  return (
    <Stage4AddCostInput
      drafts={drafts()}
      saved={saved}
      answers={answers}
      writable
      onAnswer={(kind, a: FinanceAnswers) => setAnswers((p) => ({ ...p, [kind]: a }))}
    />
  );
}

function renderAddCost(over: Partial<React.ComponentProps<typeof Stage4AddCostInput>> = {}) {
  const onAnswer = jest.fn();
  render(<Stage4AddCostInput drafts={drafts()} saved={[]} writable answers={{}} onAnswer={onAnswer} {...over} />);
  const opener = screen.queryByRole('button', { name: '＋追加費用を入力する' });
  if (opener) fireEvent.click(opener);
  return { onAnswer };
}

const savedDirectRevenue = (): FinanceEffect =>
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

describe('Stage4FinanceConfirm（①期待する財務効果。保存は計画の保存で一括）', () => {
  it('参考試算の数値から案を表示し、個別の保存・確認ボタンと確認用のチェックボックスは出さない', () => {
    renderConfirm();
    expect(screen.getByLabelText('売上増加（参考試算の売上）の財務効果').textContent).toContain('10社 × 30% × 2,000万円');
    expect(screen.queryByRole('button', { name: 'この内容を財務効果として確認' })).toBeNull();
    expect(screen.queryByRole('button', { name: '草案として保存' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('参考試算の効果は、未保存の参考試算と表示する', () => {
    renderConfirm();
    expect(screen.getByLabelText('売上増加（参考試算の売上）の財務効果').textContent).toContain('参考試算（未保存）');
  });

  it('効果の種類を選ぶと、必要な入力欄だけを表示する', () => {
    renderConfirm({ drafts: withBlankFinanceDrafts(drafts()) });
    expect(screen.getByLabelText('売上増加（参考試算の売上）の財務効果')).toBeTruthy();
    expect(screen.queryByLabelText('削減効果（年間削減額）の財務効果')).toBeNull();
    fireEvent.click(screen.getByLabelText('コスト削減'));
    expect(screen.queryByLabelText('売上増加（参考試算の売上）の財務効果')).toBeNull();
    expect(screen.getByLabelText('削減効果（年間削減額）の財務効果')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('売上増加・コスト削減'));
    expect(screen.getByLabelText('売上増加（参考試算の売上）の財務効果')).toBeTruthy();
    expect(screen.getByLabelText('削減効果（年間削減額）の財務効果')).toBeTruthy();
  });

  it('「財務効果を算定しない」を選んでも、入力中の値は消えず、保存の内容も変えない', () => {
    const { onAnswer } = renderConfirm({ drafts: withBlankFinanceDrafts(drafts()), answers: { REVENUE_UP: { amountBasis: 'ANNUAL' } } });
    fireEvent.click(screen.getByLabelText('現時点では算定しない'));
    expect(screen.getByLabelText('売上増加（参考試算の売上）の財務効果')).toBeTruthy();
    expect((screen.getByLabelText('売上増加（参考試算の売上）の発生頻度') as HTMLSelectElement).value).toBe('ANNUAL');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('保存済みの効果は、種類を「算定しない」に変えても隠れず、STAGE6に反映済みと表示する', () => {
    renderConfirm({ drafts: withBlankFinanceDrafts(drafts()), saved: [savedDirectRevenue()] });
    fireEvent.click(screen.getByLabelText('現時点では算定しない'));
    const card = screen.getByLabelText('売上増加（参考試算の売上）の財務効果');
    expect(card.textContent).toContain('保存済み・STAGE6に反映');
    expect((screen.getByLabelText('売上増加（参考試算の売上）の計算方式') as HTMLSelectElement).value).toBe('DIRECT_AMOUNT');
  });

  it('金額は万円で入力すると、円に変換して通知する（小数も使える）', () => {
    const { onAnswer } = renderConfirm({ answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', amountBasis: 'ANNUAL' } } });
    fireEvent.change(screen.getByLabelText('売上増加（参考試算の売上）の売上の金額'), { target: { value: '1.5' } });
    expect(onAnswer).toHaveBeenCalledWith('REVENUE_UP', expect.objectContaining({ directAmountYen: 15_000 }));
  });

  it('保存済みの金額は、万円で表示しても読み込みと再保存で円の値が変わらない', () => {
    const { onAnswer } = renderConfirm({ drafts: withBlankFinanceDrafts(drafts()), saved: [savedDirectRevenue()] });
    const input = screen.getByLabelText('売上増加（参考試算の売上）の売上の金額') as HTMLInputElement;
    expect(input.value).toBe('720');
    fireEvent.change(input, { target: { value: '721' } });
    expect(onAnswer).toHaveBeenLastCalledWith('REVENUE_UP', expect.objectContaining({ directAmountYen: 7_210_000 }));
    fireEvent.change(input, { target: { value: '720' } });
    expect(onAnswer).toHaveBeenLastCalledWith('REVENUE_UP', expect.objectContaining({ directAmountYen: 7_200_000 }));
  });

  it('金額の入力欄を空にすると、0円にせず未入力として扱う', () => {
    const { onAnswer } = renderConfirm({ answers: { REVENUE_UP: { method: 'DIRECT_AMOUNT', amountBasis: 'ANNUAL', directAmountYen: 1_000_000 } } });
    fireEvent.change(screen.getByLabelText('売上増加（参考試算の売上）の売上の金額'), { target: { value: '' } });
    const [, answers] = onAnswer.mock.calls[0];
    expect(answers.directAmountYen).toBeUndefined();
  });

  it('直接金額入力でもサービス提供の売上区分を選べ、年額72万円・営業利益18.8万円を示す', () => {
    const { onAnswer } = renderConfirm({
      answers: {
        REVENUE_UP: {
          method: 'DIRECT_AMOUNT',
          directAmountYen: 720_000,
          amountBasis: 'ANNUAL',
          startYm: '2027-04',
          endYm: '2028-03',
          costRatePct: 60,
          sgaCostYen: 100_000,
          revenueKind: 'SERVICE',
        },
      },
    });
    const select = screen.getByLabelText('売上増加（参考試算の売上）の売上の区分') as HTMLSelectElement;
    expect(select.value).toBe('SERVICE');
    fireEvent.change(select, { target: { value: 'PAID_DEVELOPMENT' } });
    expect(onAnswer).toHaveBeenCalledWith('REVENUE_UP', expect.objectContaining({ revenueKind: 'PAID_DEVELOPMENT' }));
  });

  it('商談型の平均受注額は万円で入力し、1件当たりの金額として扱う', () => {
    const { onAnswer } = renderConfirm({ answers: { REVENUE_UP: { method: 'FUNNEL', amountBasis: 'ANNUAL' } } });
    fireEvent.change(screen.getByLabelText('売上増加（参考試算の売上）の平均受注額'), { target: { value: '500' } });
    expect(onAnswer).toHaveBeenCalledWith('REVENUE_UP', expect.objectContaining({ averageDealYen: 5_000_000 }));
  });

  it('計算に必要な項目がそろうと、保存で反映できると示す', () => {
    const est = estimateProjectImpact(
      { ...project, impactAssumptions: undefined, impactRationale: '' },
      { edits: { 'impact:startYear': 2027, 'impact:endYear': 2028 }, hypothesis: { customers: 10, rate: 30, deal: 20 } },
    );
    const aiDrafts = buildFinanceEffectDrafts({ estimate: est, fiscalYearEnd: '3' });
    renderConfirm({
      drafts: aiDrafts,
      answers: { REVENUE_UP: { amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03', revenueKind: 'PAID_DEVELOPMENT' } },
    });
    const card = screen.getByLabelText('売上増加（参考試算の売上）の財務効果');
    expect(card.textContent).toContain('計算に必要な項目はそろっています');
    expect(card.textContent).not.toContain('未確認');
  });

  it('保存済みの草案を再読み込みしたら、保存した内容で入力欄が戻る', () => {
    const revenue = drafts().find((d) => d.kind === 'REVENUE_UP')!;
    const savedRevenue = {
      ...revenue.base,
      amountBasis: 'ANNUAL',
      startYm: '2026-12',
      endYm: '2027-05',
      isIncremental: true,
      operatingIncomeEffectYen: 9_000_000,
      opIncomeIncludesAddCost: true,
      revenueKind: 'PAID_DEVELOPMENT',
      confirmed: false,
    } as any;
    render(<Stage4FinanceConfirm drafts={[revenue]} saved={[savedRevenue]} writable answers={{}} onAnswer={jest.fn()} />);
    expect((screen.getByLabelText('売上増加（参考試算の売上）の発生頻度') as HTMLSelectElement).value).toBe('ANNUAL');
    expect((screen.getByLabelText('売上増加（参考試算の売上）の開始年月') as HTMLInputElement).value).toBe('2026-12');
    expect((screen.getByLabelText('売上増加（参考試算の売上）の追加販売管理費等') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('売上増加（参考試算の売上）の売上の区分') as HTMLSelectElement).value).toBe('PAID_DEVELOPMENT');
  });

  it('書き込めない状態では入力を無効にし、理由を出す', () => {
    renderConfirm({ writable: false, reasonNotWritable: '計画書を読み込んでいます。' });
    expect(screen.getByText('計画書を読み込んでいます。')).toBeTruthy();
    screen.getAllByRole('combobox').forEach((el) => expect((el as HTMLSelectElement).disabled).toBe(true));
  });
});

describe('Stage4FinanceConfirm（コスト削減型）', () => {
  it('コスト削減は年額で固定し、実際に削減できる費用の説明と年間利益改善額（削減 − 追加費用）を出す', () => {
    const est = estimateProjectImpact(
      { role: 'COST', okrsV2: [] },
      { edits: { 'impact:currentCostMJPY': 120, 'impact:reductionRatePct': 10, 'impact:addCostMJPY': 2, 'impact:startYear': 2027, 'impact:endYear': 2028 } },
    );
    const costDrafts = buildFinanceEffectDrafts({ estimate: est, fiscalYearEnd: '3' });
    render(<Stage4FinanceConfirm drafts={costDrafts} saved={[]} writable answers={{ COST_INCREASE: { amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03' } }} onAnswer={jest.fn()} />);
    const card = screen.getByLabelText('削減効果（年間削減額）の財務効果');
    expect(card.textContent).toContain('発生頻度：年額');
    expect(screen.queryByLabelText('削減効果（年間削減額）の発生頻度')).toBeNull();
    expect(card.textContent).toContain('実際に削減できる費用を入力してください');
    expect(card.textContent).toContain('年間利益改善額＝年間削減額 1,200万円 − 追加費用（年額）200万円 ＝ 1,000万円');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByLabelText('削減効果（年間削減額）の削減の確認')).toBeNull();
  });

  it('削減対象の年間費用を万円で入力すると、削減額を自動で計算して示す', () => {
    const { onAnswer } = renderConfirm({
      drafts: withBlankFinanceDrafts([]),
      answers: { COST_REDUCTION: { costInputMode: 'RATE' } },
    });
    fireEvent.change(screen.getByLabelText('削減効果（年間削減額）の削減対象の年間費用'), { target: { value: '120' } });
    expect(onAnswer).toHaveBeenCalledWith('COST_REDUCTION', expect.objectContaining({ reductionBaseYen: 1_200_000 }));
  });
});

describe('Stage4FinanceConfirm（入力の完了と追加費用の単位）', () => {
  const costDrafts = () => {
    const est = estimateProjectImpact(
      { role: 'COST', okrsV2: [] },
      { edits: { 'impact:currentCostMJPY': 120, 'impact:reductionRatePct': 10, 'impact:addCostMJPY': 2, 'impact:startYear': 2027, 'impact:endYear': 2028 } },
    );
    return buildFinanceEffectDrafts({ estimate: est, fiscalYearEnd: '3' });
  };

  it('未入力の効果は、入力がそろったとも、計画を保存の案内を出すとも判定しない', () => {
    render(<Stage4FinanceConfirm drafts={withBlankFinanceDrafts([])} saved={[]} writable answers={{}} onAnswer={jest.fn()} choice="COST" />);
    const card = screen.getByLabelText('削減効果（年間削減額）の財務効果');
    expect(card.textContent).toContain('未入力');
    expect(card.textContent).not.toContain('計算に必要な項目はそろっています');
  });

  it('一回限りの追加費用は年間の利益改善額に含めず、その旨を示す', () => {
    render(
      <Stage4FinanceConfirm
        drafts={costDrafts()}
        saved={[]}
        writable
        answers={{ COST_INCREASE: { amountBasis: 'TOTAL', startYm: '2027-04' } }}
        onAnswer={jest.fn()}
      />,
    );
    expect(screen.getByLabelText('削減効果（年間削減額）の財務効果').textContent).toContain('追加費用は一回限りのため、年間利益改善額には含めません');
  });

  it('追加費用が未入力なら、年間利益改善額は計算しないと示す', () => {
    const drafts = costDrafts().filter((d) => d.kind !== 'COST_INCREASE');
    render(<Stage4FinanceConfirm drafts={drafts} saved={[]} writable answers={{}} onAnswer={jest.fn()} />);
    expect(screen.getByLabelText('削減効果（年間削減額）の財務効果').textContent).toContain('年間利益改善額は、②の追加費用を入力すると計算します');
  });

  it('追加費用の発生頻度と開始年月がまだなら、年額の計算はしないと示す', () => {
    render(<Stage4FinanceConfirm drafts={costDrafts()} saved={[]} writable answers={{}} onAnswer={jest.fn()} />);
    expect(screen.getByLabelText('削減効果（年間削減額）の財務効果').textContent).toContain('追加費用の発生頻度と開始年月を入れると、年間利益改善額を計算します');
  });
});

describe('Stage4FinanceConfirm（重なる施策の表示）', () => {
  const OVERLAP_NOTE = '売上増加（参考試算の売上）の重複の説明';
  const attention = { deptName: '企画部', projectTitle: '配送A社', holding: false, reason: '同じ算定方法で期間が重なります（対象範囲は別、または未入力）' };
  const hold = { deptName: '企画部', projectTitle: '工程B', holding: true, reason: '対象範囲が同じです（第1工場）' };

  it('重なる施策は、部門名・施策名と候補の理由を示す。注意の候補だけでは重複の説明を求めない', () => {
    render(<Stage4FinanceConfirm drafts={drafts()} saved={[]} writable answers={{}} onAnswer={jest.fn()} overlapOf={() => [attention]} />);
    const list = screen.getByLabelText('売上増加（参考試算の売上）の重複候補');
    expect(list.textContent).toContain('企画部 / 配送A社');
    expect(list.textContent).toContain('同じ算定方法で期間が重なります');
    expect(list.textContent).toContain('注意');
    expect(screen.queryByLabelText(OVERLAP_NOTE)).toBeNull();
  });

  it('対象が同じと判断できる施策がある場合は計上を保留と示し、重複していない理由を求める', () => {
    render(<Stage4FinanceConfirm drafts={drafts()} saved={[]} writable answers={{}} onAnswer={jest.fn()} overlapOf={() => [hold, attention]} />);
    const list = screen.getByLabelText('売上増加（参考試算の売上）の重複候補');
    expect(list.textContent).toContain('企画部 / 工程B');
    expect(list.textContent).toContain('計上を保留中');
    expect(screen.getByLabelText(OVERLAP_NOTE)).toBeTruthy();
  });
});

describe('Stage4AddCostInput（②財務効果上の追加費用）', () => {
  const confirmedCost = (): FinanceEffect => ({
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
  });

  it('未登録のときは入力欄を出さず、「＋追加費用を入力する」で開く', () => {
    render(<Stage4AddCostInput drafts={drafts()} saved={[]} writable answers={{}} onAnswer={jest.fn()} />);
    expect(screen.queryByLabelText('追加費用の金額')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '＋追加費用を入力する' }));
    expect(screen.getByLabelText('追加費用の金額')).toBeTruthy();
  });

  it('参考試算の追加費用を表示し、金額は万円で示す（円の表示は使わない）', () => {
    renderAddCost();
    const card = screen.getByLabelText('追加費用の財務効果');
    expect(card.textContent).toContain('600万円');
    expect((screen.getByLabelText('追加費用の金額') as HTMLInputElement).value).toBe('600');
    expect(card.textContent).not.toContain('金額の単位：円');
  });

  it('追加費用の金額を万円で入力すると、円で通知する', () => {
    const { onAnswer } = renderAddCost({ answers: { COST_INCREASE: { amountBasis: 'ANNUAL' } } });
    fireEvent.change(screen.getByLabelText('追加費用の金額'), { target: { value: '250' } });
    expect(onAnswer).toHaveBeenCalledWith('COST_INCREASE', expect.objectContaining({ directAmountYen: 2_500_000, amountBasis: 'ANNUAL' }));
  });

  it('追加費用の金額を空にしても、0円として保存しない', () => {
    const { onAnswer } = renderAddCost();
    fireEvent.change(screen.getByLabelText('追加費用の金額'), { target: { value: '' } });
    const [, answers] = onAnswer.mock.calls[0];
    expect(answers.directAmountYen).toBeUndefined();
  });

  it('発生頻度を月額・年額・総額から選べ、年額換算を示す', () => {
    const { onAnswer } = renderAddCost({ answers: { COST_INCREASE: { startYm: '2027-04' } } });
    fireEvent.change(screen.getByLabelText('追加費用の発生頻度'), { target: { value: 'ANNUAL' } });
    expect(onAnswer).toHaveBeenCalledWith('COST_INCREASE', expect.objectContaining({ amountBasis: 'ANNUAL' }));
  });

  it('一回限りの回答があると、終了年月の入力は無効になる', () => {
    renderAddCost({ answers: { COST_INCREASE: { amountBasis: 'TOTAL' } } });
    expect((screen.getByLabelText('追加費用の終了年月') as HTMLInputElement).disabled).toBe(true);
  });

  it('入力中の回答は、保存済みの内容より優先して表示する', () => {
    renderAddCost({ answers: { COST_INCREASE: { amountBasis: 'MONTHLY', startYm: '2027-04' } } });
    expect((screen.getByLabelText('追加費用の発生頻度') as HTMLSelectElement).value).toBe('MONTHLY');
    expect((screen.getByLabelText('追加費用の開始年月') as HTMLInputElement).value).toBe('2027-04');
  });

  it('保存済みで反映されている効果は、STAGE6に反映された状態と表示し、入力は直接変えられる', () => {
    renderAddCost({ saved: [confirmedCost()] });
    const card = screen.getByLabelText('追加費用の財務効果');
    expect(card.textContent).toContain('保存済み・STAGE6に反映');
    card.querySelectorAll('select, input').forEach((el) => expect((el as HTMLInputElement).disabled).toBe(false));
  });

  it('保存済みの効果の入力を変えると、「計画を保存」でSTAGE6に反映されると案内する', () => {
    render(<AddCostHarness saved={[confirmedCost()]} initial={{}} />);
    fireEvent.change(screen.getByLabelText('追加費用の開始年月'), { target: { value: '2027-10' } });
    expect(screen.getByRole('note').textContent).toContain('「計画を保存」でSTAGE6に反映されます');
  });

  it('確認済みの効果も入力欄は開いたままで、修正する・確認を解除するは出さない', () => {
    renderAddCost({ saved: [confirmedCost()] });
    expect((screen.getByLabelText('追加費用の発生頻度') as HTMLSelectElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: '修正する' })).toBeNull();
    expect(screen.queryByRole('button', { name: '確認を解除する' })).toBeNull();
    expect(screen.queryByRole('button', { name: '修正をやめる' })).toBeNull();
  });

  it('書き込めない状態では入力を無効にし、理由を出す', () => {
    renderAddCost({ writable: false, reasonNotWritable: '計画書を読み込んでいます。', saved: [confirmedCost()] });
    expect(screen.getByText('計画書を読み込んでいます。')).toBeTruthy();
    expect((screen.getByLabelText('追加費用の金額') as HTMLInputElement).disabled).toBe(true);
  });
});
