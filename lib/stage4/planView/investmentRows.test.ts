import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';
import { checkInvestmentRow, investmentRowFromAddCost, investmentRowOf, newInvestmentRow, removeInvestmentRecords, upsertInvestmentRecords, type InvestmentRowDraft } from './investmentRows';

const base = (overrides: Partial<InvestmentRowDraft>): InvestmentRowDraft => ({ ...newInvestmentRow('rec-1'), ...overrides });

describe('checkInvestmentRow', () => {
  it('一時支出のCAPEXは、総額・支出年月の明細にする', () => {
    const r = checkInvestmentRow(base({ name: '検査装置', category: 'CAPEX', amount: '3000000', recurrence: 'ONE_TIME', paymentYm: '2026-09' }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record).toEqual({
      id: 'rec-1',
      type: 'OTHER',
      name: '検査装置',
      amount: 3000000,
      spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-09' },
    });
  });

  it('継続支出のOPEXは、金額基準と営業利益との関係を持つ', () => {
    const r = checkInvestmentRow(
      base({
        name: '外注費',
        category: 'OPEX',
        amount: '100000',
        recurrence: 'RECURRING',
        startYm: '2026-04',
        endYm: '2026-06',
        amountBasis: 'MONTHLY',
        opexRelation: 'NOT_IN_PLAN',
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record.spend).toEqual({
      category: 'OPEX',
      recurrence: 'RECURRING',
      amountBasis: 'MONTHLY',
      startYm: '2026-04',
      endYm: '2026-06',
      opexRelation: 'NOT_IN_PLAN',
    });
  });

  it('未入力・0円・不正な年月は、理由つきで保存しない（0円を確定しない）', () => {
    const zero = checkInvestmentRow(base({ name: 'x', category: 'CAPEX', amount: '0', recurrence: 'ONE_TIME', paymentYm: '2026-09' }));
    expect(zero).toEqual({ ok: false, reasons: ['金額（0より大きい円の整数）'] });

    const empty = checkInvestmentRow(base({ name: 'x', category: 'CAPEX', amount: '', recurrence: 'ONE_TIME', paymentYm: '2026-13' }));
    expect(empty).toEqual({ ok: false, reasons: ['金額（0より大きい円の整数）', '支出年月'] });
  });

  it('OPEXは営業利益との関係が未回答なら保存しない', () => {
    const r = checkInvestmentRow(base({ name: '人件費', category: 'OPEX', amount: '500000', recurrence: 'ONE_TIME', paymentYm: '2026-05' }));
    expect(r).toEqual({ ok: false, reasons: ['営業利益との関係'] });
  });

  it('継続支出は終了年月が開始年月より前なら保存しない', () => {
    const r = checkInvestmentRow(
      base({ name: '設備保守', category: 'CAPEX', amount: '1000', recurrence: 'RECURRING', startYm: '2026-06', endYm: '2026-04', amountBasis: 'TOTAL' }),
    );
    expect(r).toEqual({ ok: false, reasons: ['終了年月が開始年月より前'] });
  });
});

describe('investmentRowOf', () => {
  it('保存済みの明細を入力行に戻し、同じ内容で再び検証できる', () => {
    const record: ExecutionHumanInvestment = {
      id: 'rec-9',
      type: 'OTHER',
      name: '外注費',
      amount: 120000,
      spend: { category: 'OPEX', recurrence: 'RECURRING', amountBasis: 'ANNUAL', startYm: '2026-04', endYm: '2027-03', opexRelation: 'IN_PLAN' },
    };
    const row = investmentRowOf(record);
    expect(row).toMatchObject({ recordId: 'rec-9', name: '外注費', category: 'OPEX', amount: '120000', amountBasis: 'ANNUAL', opexRelation: 'IN_PLAN' });
    const again = checkInvestmentRow(row);
    expect(again.ok && again.record.spend).toEqual(record.spend);
  });
});

describe('upsertInvestmentRecords', () => {
  it('同じIDの明細だけ置き換え、他の明細・並び順・重複判断を残す', () => {
    const existing: ExecutionHumanInvestment[] = [
      { id: 'a', type: 'TRAINING', amount: 50000, headcount: 2, spend: { category: 'OPEX', recurrence: 'ONE_TIME', paymentYm: '2026-05' } },
      {
        id: 'b',
        type: 'OTHER',
        name: '旧名',
        amount: 1000000,
        spend: {
          category: 'CAPEX',
          recurrence: 'ONE_TIME',
          amountBasis: 'TOTAL',
          paymentYm: '2026-06',
          duplicateReview: { decision: 'DIFFERENT', fingerprint: 'old' },
        },
      },
    ];
    const next = upsertInvestmentRecords(existing, [
      { id: 'b', type: 'OTHER', name: '新名', amount: 2000000, spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-07' } },
      { id: 'c', type: 'OTHER', name: '追加', amount: 300000, spend: { category: 'OPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-08', opexRelation: 'NOT_IN_PLAN' } },
    ]);
    expect(next.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(next[0]).toBe(existing[0]);
    expect(next[1]).toMatchObject({ name: '新名', amount: 2000000 });
    expect(next[1].spend).toEqual({
      category: 'CAPEX',
      recurrence: 'ONE_TIME',
      amountBasis: 'TOTAL',
      paymentYm: '2026-07',
      duplicateReview: { decision: 'DIFFERENT', fingerprint: 'old' },
    });
  });

  it('既存の明細がないときは追加だけする', () => {
    expect(upsertInvestmentRecords(undefined, [{ id: 'n', type: 'OTHER', name: 'n', amount: 1, spend: { category: 'CAPEX' } }])).toHaveLength(1);
  });
});

describe('removeInvestmentRecords', () => {
  const capex = (id: string): ExecutionHumanInvestment => ({ id, type: 'OTHER', name: `設備${id}`, amount: 1, spend: { category: 'CAPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-09' } });
  const opex = (id: string): ExecutionHumanInvestment => ({ id, type: 'OTHER', name: `外注${id}`, amount: 2, spend: { category: 'OPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2026-10', opexRelation: 'NOT_IN_PLAN' } });

  it('指定IDの投資明細だけを取り除き、他の明細と並び順は変えない', () => {
    const list = [capex('a'), opex('b'), capex('c')];
    expect(removeInvestmentRecords(list, ['b']).map((r) => r.id)).toEqual(['a', 'c']);
    expect(list).toHaveLength(3);
  });

  it('投資明細として扱えないもの（名称・区分のない既存の明細）は、同じIDでも取り除かない', () => {
    const legacy = { id: 'x', type: 'TRAINING', amount: 5, spend: undefined } as unknown as ExecutionHumanInvestment;
    expect(removeInvestmentRecords([legacy], ['x'])).toEqual([legacy]);
  });

  it('該当IDがなければ、何も取り除かない（削除済みの再実行で他の明細を消さない）', () => {
    expect(removeInvestmentRecords([capex('a')], ['zzz']).map((r) => r.id)).toEqual(['a']);
    expect(removeInvestmentRecords(undefined, ['a'])).toEqual([]);
  });
});

describe('追加経費の行の作成', () => {
  it('追加経費の行は、区分を指定して作る（追加ボタンごとの区分）', () => {
    expect(newInvestmentRow('r1', 'OPEX').category).toBe('OPEX');
    expect(newInvestmentRow('r1').category).toBe('');
  });

  it('財務効果の追加費用（年額）を、同じ費用の追加経費の行に入れる。金額は円のまま、関係は同じ費用', () => {
    const effect = { kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 6_000_000, amountBasis: 'ANNUAL', startYm: '2027-04', endYm: '2028-03', confirmed: true } as FinanceEffect;
    const row = investmentRowFromAddCost(effect, 'r2');
    expect(row).toEqual(expect.objectContaining({ category: 'OPEX', amount: '6000000', recurrence: 'RECURRING', startYm: '2027-04', endYm: '2028-03', amountBasis: 'ANNUAL', opexRelation: 'SAME_AS_ADD_COST' }));
    expect(checkInvestmentRow(row).ok).toBe(true);
  });

  it('一回限りの追加費用は、支出年月に開始月を入れる', () => {
    const effect = { kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 500_000, amountBasis: 'TOTAL', startYm: '2027-06', confirmed: true } as FinanceEffect;
    const row = investmentRowFromAddCost(effect, 'r3');
    expect(row).toEqual(expect.objectContaining({ recurrence: 'ONE_TIME', paymentYm: '2027-06', amount: '500000' }));
    expect(checkInvestmentRow(row).ok).toBe(true);
  });
});
