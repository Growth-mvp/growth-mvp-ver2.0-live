import type { Department } from '@/types/strategy';
import { guardFinanceEffectConfirmation, normalizeFinanceEffect } from '@/lib/financeEffect';
import { buildFinanceEffectTrial } from './financeEffectPlan';

const FY = [2026, 2027, 2028];

const dept = (name: string, projects: unknown[]) => ({ id: name, name, projects }) as unknown as Department;
const proj = (title: string, financeEffect?: unknown, extra: Record<string, unknown> = {}) => ({
  id: title,
  title,
  role: 'REVENUE',
  financeEffect,
  ...extra,
});
const base = { confirmed: true, sourceNote: '見積書（架空）' };

const yearsOf = (t: ReturnType<typeof buildFinanceEffectTrial>) =>
  t.years.map((y) => [y.fiscalYear, y.revenueYen, y.operatingEffectYen]);

describe('STAGE4→6 財務効果の条件付き試算（決算3月・架空企業）', () => {
  it.each([
    [{ costRatePct: 50, sgaCostYen: 0 }, 500_000],
    [{ costRatePct: 50, sgaCostYen: 1_200_000 }, 400_000],
    [{ operatingIncomeEffectYen: 3_600_000 }, 300_000],
    [{ operatingIncomeEffectYen: 0 }, 0],
    [{}, null],
  ])('月次と年度が同じ営業利益を計算する (%j)', (operatingFields, perMonthYen) => {
    const effect = {
      ...base, kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 12_000_000,
      amountBasis: 'ANNUAL', startYm: '2026-04', endYm: '2027-03', ...operatingFields,
    };
    const trial = buildFinanceEffectTrial({
      departments: [dept('営業部', [proj('新規開拓', effect)])],
      fiscalYearEnd: '3', fiscalYears: [2027], monthlyFiscalYear: 2027,
    });
    expect(trial.monthlyPlan).toHaveLength(12);
    expect(trial.monthlyPlan?.[0].ym).toBe('2026-04');
    expect(trial.monthlyPlan?.[11].ym).toBe('2027-03');
    expect(trial.monthlyPlan?.map((month) => month.operatingIncomeYen)).toEqual(Array(12).fill(perMonthYen));
    expect(trial.projects[0].years[0].operatingIncomeYen).toBe(perMonthYen === null ? null : perMonthYen * 12);
  });

  it('決算期をまたぐ売上効果と単発OPEXを該当月に計上し、年度の合計と一致する', () => {
    const projects = [proj('配送改善', {
      ...base, kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000,
      amountBasis: 'MONTHLY', startYm: '2027-02', endYm: '2027-05', costRatePct: 50, sgaCostYen: 0,
    }, {
      executionHumanInvestments: [{
        id: 'opex-april', type: 'OTHER', name: '単発外注', amount: 100_000,
        spend: { category: 'OPEX', recurrence: 'ONE_TIME', amountBasis: 'TOTAL', paymentYm: '2027-04', opexRelation: 'NOT_IN_PLAN' },
      }],
    })];
    const departments = [dept('物流部', projects)];
    const trial = buildFinanceEffectTrial({ departments, fiscalYearEnd: '3', fiscalYears: [2027, 2028], monthlyFiscalYear: 2028 });
    expect(trial.monthlyPlan?.slice(0, 3)).toEqual([
      { ym: '2027-04', revenueYen: 1_000_000, operatingIncomeYen: 400_000 },
      { ym: '2027-05', revenueYen: 1_000_000, operatingIncomeYen: 500_000 },
      { ym: '2027-06', revenueYen: 0, operatingIncomeYen: 0 },
    ]);
    const sum = trial.monthlyPlan?.reduce((total, month) => total + (month.operatingIncomeYen ?? 0), 0);
    expect(sum).toBe(900_000);
    expect(sum).toBe(trial.years[1].revenueOperatingIncomeYen! + trial.years[1].operatingEffectYen);
    expect(trial.years[0].operatingEffectYen).toBe(0);
  });

  it('A 売上増加のみ：年額1,200万円、2026年6月開始 → FY2027は10か月分、FY2028は12か月分。営業利益は未算定', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('営業部', [proj('新規開拓', { ...base, kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 12_000_000, amountBasis: 'ANNUAL', startYm: '2026-06' })])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 10_000_000, 0],
      [2028, 12_000_000, 0],
    ]);
    expect(t.revenueCostUnknown).toEqual([{ deptName: '営業部', projectTitle: '新規開拓' }]);
  });

  it('B 費用削減のみ：月額10万円、2026年4月〜2027年3月 → FY2027のみ120万円', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('工程改善', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 100_000, amountBasis: 'MONTHLY', startYm: '2026-04', endYm: '2027-03' })])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, 1_200_000],
      [2028, 0, 0],
    ]);
  });

  it('C 追加費用のみ：一回限り300万円、2026年10月〜2027年3月（6か月均等）→ FY2027に−300万円、合計は一致', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('設備保守の外注', { ...base, kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 3_000_000, amountBasis: 'TOTAL', startYm: '2026-10', endYm: '2027-03' })])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, -3_000_000],
      [2028, 0, 0],
    ]);
    expect(t.years.reduce((s, y) => s + y.operatingEffectYen, 0)).toBe(-3_000_000);
  });

  it('D 翌年度から発生：年額120万円、2027年4月開始 → FY2026・FY2027は0、FY2028に120万円', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('管理部', [proj('間接費の見直し', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_200_000, amountBasis: 'ANNUAL', startYm: '2027-04' })])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, 0],
      [2028, 0, 1_200_000],
    ]);
  });

  it('E 複数施策の共存：旧来の金額は加算せず参照のみ', () => {
    const t = buildFinanceEffectTrial({
      departments: [
        dept('製造部', [proj('工程改善', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 100_000, amountBasis: 'MONTHLY', startYm: '2026-04' })]),
        dept('営業部', [proj('新規開拓', { ...base, kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 6_000_000, amountBasis: 'ANNUAL', startYm: '2026-04' }, { impactRevenueMJPY: 50 })]),
      ],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 6_000_000, 1_200_000],
      [2028, 6_000_000, 1_200_000],
    ]);
    expect(t.legacyReferenced).toEqual([{ deptName: '営業部', projectTitle: '新規開拓' }]);
  });

  it('F 確認済み・未確認・入力不足・非財務が混在：確認済みの1件だけ試算に入り、理由を一覧にする', () => {
    const t = buildFinanceEffectTrial({
      departments: [
        dept('製造部', [
          proj('工程改善', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_200_000, amountBasis: 'ANNUAL', startYm: '2026-04' }),
          proj('下書き', { ...base, confirmed: false, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 2_400_000, amountBasis: 'ANNUAL', startYm: '2026-04' }),
        ]),
        dept('営業部', [
          proj('根拠なし', { kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 9_000_000, amountBasis: 'ANNUAL', startYm: '2026-04', confirmed: true }),
          proj('社内向け', { kind: 'NOT_FINANCIAL', confirmed: true }),
        ]),
      ],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, 1_200_000],
      [2028, 0, 1_200_000],
    ]);
    expect(t.excluded.map((e) => e.projectTitle)).toEqual(['下書き', '根拠なし', '社内向け']);
    expect(t.excluded[0].reason).toContain('未反映');
    expect(t.excluded[1].reason).toContain('算定根拠・出所');
    expect(t.excluded[2].reason).toContain('非財務');
  });

  it('G 保存・再読込・施策の改名と並べ替え：試算結果は変わらない', () => {
    const effectA = { ...base, kind: 'REVENUE_UP', method: 'DIRECT_AMOUNT', directAmountYen: 6_000_000, amountBasis: 'ANNUAL', startYm: '2026-04' };
    const effectB = { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 100_000, amountBasis: 'MONTHLY', startYm: '2026-04' };
    const before = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('工程改善', effectB)]), dept('営業部', [proj('新規開拓', effectA)])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    const reloaded = JSON.parse(JSON.stringify([effectA, effectB])).map((e: unknown) => normalizeFinanceEffect(e));
    const after = buildFinanceEffectTrial({
      departments: [
        dept('営業部（改名）', [proj('新規開拓・改', reloaded[0])]),
        dept('製造部', [proj('工程改善', reloaded[1])]),
      ],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(after)).toEqual(yearsOf(before));
    expect(after.included).toHaveLength(2);
  });

  it('保存済みの金額を変更すると試算から外れ、保存し直すまで反映されない', () => {
    const confirmed = { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_200_000, amountBasis: 'ANNUAL', startYm: '2026-04' };
    const released = guardFinanceEffectConfirmation(confirmed, { ...confirmed, directAmountYen: 2_400_000 });
    expect(released?.confirmed).toBe(false);
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('工程改善', released)])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(t.included).toEqual([]);
    expect(t.excluded[0].reason).toContain('未反映');
    expect(yearsOf(t).every(([, r, o]) => r === 0 && o === 0)).toBe(true);
  });

  it('一回限りの効果で終了時期がなければ、全額を開始月に計上する', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('設備撤去', { ...base, kind: 'COST_INCREASE', method: 'DIRECT_AMOUNT', directAmountYen: 500_000, amountBasis: 'TOTAL', startYm: '2027-02' })])],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, -500_000],
      [2028, 0, 0],
    ]);
  });

  it('決算月が未設定なら試算せず、ready=false を返す', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('工程改善', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_200_000, amountBasis: 'ANNUAL', startYm: '2026-04' })])],
      fiscalYearEnd: undefined,
      fiscalYears: FY,
    });
    expect(t.ready).toBe(false);
    expect(t.years).toEqual([]);
  });

  it('決算月12月では、2026年1月開始の年額は FY2026 に入る', () => {
    const t = buildFinanceEffectTrial({
      departments: [dept('製造部', [proj('工程改善', { ...base, kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_200_000, amountBasis: 'ANNUAL', startYm: '2026-01' })])],
      fiscalYearEnd: '12',
      fiscalYears: [2026, 2027],
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 1_200_000],
      [2027, 0, 1_200_000],
    ]);
  });
});

describe('確定フラグが真偽値でない場合は試算に入らない（画面の判定と一致）', () => {
  it('confirmed が文字列 "false" の施策は、STAGE6の試算に反映されない', () => {
    const t = buildFinanceEffectTrial({
      departments: [
        dept('営業部', [
          proj('文字列の確定フラグ', {
            ...base,
            confirmed: 'false',
            kind: 'REVENUE_UP',
            method: 'DIRECT_AMOUNT',
            directAmountYen: 12_000_000,
            amountBasis: 'ANNUAL',
            startYm: '2026-06',
          }),
        ]),
      ],
      fiscalYearEnd: '3',
      fiscalYears: FY,
    });
    expect(yearsOf(t)).toEqual([
      [2026, 0, 0],
      [2027, 0, 0],
      [2028, 0, 0],
    ]);
  });
});
