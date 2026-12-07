import { parseYenAmounts } from './instruction';

export type Stage6InputField =
  | 'targetRevenueYen' | 'targetOperatingIncomeYen' | 'targetYear'
  | 'minCashYen' | 'taxRate' | 'depreciationYen' | 'arRatio' | 'inventoryRatio' | 'apRatio'
  | 'scenarioRevenueYen' | 'scenarioOperatingIncomeYen'
  | `loan:${'existing' | 'new'}:${string}:${'annualRate' | 'amountYen' | 'balanceYen' | 'termYears' | 'graceYears' | 'drawYear' | 'drawMonth'}`;
export type Stage6Input = { field: Stage6InputField; value: number; label: string; year?: number };

const TARGET_LABEL: Record<Stage6InputField, string> = {
  targetRevenueYen: '目標売上',
  targetOperatingIncomeYen: '目標営業利益',
  targetYear: '目標年度',
  minCashYen: '最低必要現預金',
  taxRate: '税率',
  depreciationYen: '減価償却費',
  arRatio: '売上債権比率',
  inventoryRatio: '棚卸資産比率',
  apRatio: '仕入債務比率',
  scenarioRevenueYen: '既存事業の売上増減',
  scenarioOperatingIncomeYen: '既存事業の営業利益増減',
};

function scenarioAmount(text: string): number | null {
  const amounts = parseYenAmounts(text);
  if (amounts.length !== 1) return null;
  const value = amounts[0];
  if (value > 1e15) return null;
  return /▲|△|マイナス|[-−]/.test(text) ? -value : value;
}

/** STAGE6の明示された数値条件だけを読む。相談・曖昧な条件は操作にしない。 */
export function parseStage6Input(text: string, csvFinanceData?: unknown): Stage6Input | null {
  const t = text.normalize('NFKC').trim().replace(/[。.]$/, '');
  if (/[?？]|たい|考え|検討|かな|でしょう/.test(t) || !/(?:STAGE6|ステージ6|試算|シミュレーション)/i.test(t)) return null;
  if (!/(?:設定|変更|修正|にして)(?:して|してください)?$/.test(t)) return null;

  const loan = t.match(/(新規借入|既存借入)[「『]([^」』]+)[」』]の(金利|借入額|残高|返済期間|据置期間|借入年度|借入年|借入月)を(.+?)(?:に|へ)(?:設定|変更|修正)(?:して|してください)?$/);
  if (loan) {
    const bucket = loan[1] === '新規借入' ? 'new' : 'existing';
    const snapshot = (csvFinanceData as { financePlanAssumptions?: Record<string, unknown> } | undefined)?.financePlanAssumptions;
    const list = snapshot?.[bucket === 'new' ? 'newLoans' : 'existingLoans'];
    const hits = Array.isArray(list) ? list.filter((l) => l.name === loan[2]) : [];
    if (hits.length !== 1 || !/^[A-Za-z0-9_-]{1,100}$/.test(hits[0].id)) return null;
    const keys = { 金利: 'annualRate', 借入額: 'amountYen', 残高: 'balanceYen', 返済期間: 'termYears', 据置期間: 'graceYears', 借入年度: 'drawYear', 借入年: 'drawYear', 借入月: 'drawMonth' } as const;
    const key = keys[loan[3] as keyof typeof keys];
    if (bucket === 'existing' && !['annualRate', 'balanceYen'].includes(key) || bucket === 'new' && key === 'balanceYen') return null;
    let value: number;
    if (key === 'amountYen' || key === 'balanceYen') {
      const amounts = parseYenAmounts(loan[4]);
      if (amounts.length !== 1) return null;
      value = amounts[0];
    } else if (key === 'annualRate') {
      if (!/^\d+(?:\.\d+)?%$/.test(loan[4])) return null;
      value = Number(loan[4].slice(0, -1)) / 100;
    } else {
      if (!/^\d+(?:年度|年|月)?$/.test(loan[4])) return null;
      value = Number(loan[4].replace(/年度|[年月]/g, ''));
    }
    if (!validLoanValue(key, value)) return null;
    return { field: `loan:${bucket}:${hits[0].id}:${key}`, value, label: `${loan[1]}「${loan[2]}」の${loan[3]}` };
  }

  const scenario = t.match(/(?:(?:既存事業の)?)(20\d{2})年度の(?:既存事業の)?(売上(?:高)?(?:の)?増減|営業利益(?:の)?増減|売上増減|営業利益増減)(?:を|は)(.+?)(?:に|へ)(?:設定|変更|修正)(?:して|してください)?$/);
  if (scenario) {
    const year = Number(scenario[1]);
    const value = scenarioAmount(scenario[3]);
    if (year < 2000 || year > 2100 || value === null) return null;
    const field: Stage6InputField = /営業利益/.test(scenario[2]) ? 'scenarioOperatingIncomeYen' : 'scenarioRevenueYen';
    return { field, year, value, label: `${year}年度の${TARGET_LABEL[field]}` };
  }

  const year = t.match(/(?:目標年度|目標年)を?\s*((?:20)\d{2})\s*年度?(?:に)?(?:設定|変更|修正|にして)(?:して|してください)?$/);
  if (year) {
    const value = Number(year[1]);
    if (value < 2000 || value > 2100) return null;
    return { field: 'targetYear', value, label: TARGET_LABEL.targetYear };
  }

  const assumptionField: Stage6InputField | null = /(?:最低必要現預金|最低現預金|必要現預金)/.test(t)
    ? 'minCashYen'
    : /(?:減価償却費|償却費)/.test(t)
      ? 'depreciationYen'
      : /(?:税率|法人税率)/.test(t)
        ? 'taxRate'
        : /(?:売上債権比率|売掛金比率)/.test(t)
          ? 'arRatio'
          : /(?:棚卸資産比率|在庫比率)/.test(t)
            ? 'inventoryRatio'
            : /(?:仕入債務比率|買掛金比率)/.test(t)
              ? 'apRatio'
              : null;
  if (assumptionField === 'taxRate' || assumptionField === 'arRatio' || assumptionField === 'inventoryRatio' || assumptionField === 'apRatio') {
    const percent = t.match(/(?:を|は)\s*(\d+(?:\.\d+)?)\s*[%％](?:に)?(?:設定|変更|修正|にして)(?:して|してください)?$/);
    if (!percent) return null;
    const percentValue = Number(percent[1]);
    if (percentValue < 0 || percentValue > 100) return null;
    return { field: assumptionField, value: percentValue / 100, label: TARGET_LABEL[assumptionField] };
  }
  if (assumptionField === 'minCashYen' || assumptionField === 'depreciationYen') {
    const amounts = parseYenAmounts(t);
    if (amounts.length !== 1 || amounts[0] < 0 || amounts[0] > 1e15) return null;
    return { field: assumptionField, value: amounts[0], label: TARGET_LABEL[assumptionField] };
  }

  const field = /営業利益目標|目標営業利益/.test(t)
    ? 'targetOperatingIncomeYen'
    : /売上目標|目標売上/.test(t) ? 'targetRevenueYen' : null;
  if (!field) return null;
  const amounts = parseYenAmounts(t);
  if (amounts.length !== 1 || amounts[0] < 0 || amounts[0] > 1e15) return null;
  return { field, value: amounts[0], label: TARGET_LABEL[field] };
}

export function stage6RawValue(csvFinanceData: unknown, field: Stage6InputField, currentCompanyId?: string | null, year?: number): number | null {
  if (!csvFinanceData || typeof csvFinanceData !== 'object' || Array.isArray(csvFinanceData)) return null;
  const snapshot = (csvFinanceData as Record<string, unknown>).financePlanAssumptions;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  if (currentCompanyId && (snapshot as Record<string, unknown>).companyId !== currentCompanyId) return null;
  const loan = loanFieldOf(field);
  if (loan) {
    const list = (snapshot as Record<string, unknown>)[loan.bucket === 'new' ? 'newLoans' : 'existingLoans'];
    const hits = Array.isArray(list) ? list.filter((l) => l.id === loan.id) : [];
    const value = hits.length === 1 ? hits[0][loan.key] : null;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  const cashFlow = (snapshot as Record<string, unknown>).cashFlow;
  if (!cashFlow || typeof cashFlow !== 'object' || Array.isArray(cashFlow)) return null;
  let value: unknown;
  if (field === 'scenarioRevenueYen' || field === 'scenarioOperatingIncomeYen') {
    if (typeof year !== 'number') return null;
    const scenario = (cashFlow as Record<string, unknown>).baseScenario;
    if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) return null;
    const entry = (scenario as Record<string, unknown>)[String(year)];
    const key = field === 'scenarioRevenueYen' ? 'revenueYen' : 'operatingIncomeYen';
    value = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>)[key] : null;
  } else value = (cashFlow as Record<string, unknown>)[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function stage6DisplayValue(field: Stage6InputField, value: number | null): string {
  if (value === null) return '未設定';
  const loan = loanFieldOf(field);
  if (loan?.key === 'annualRate') return `${value * 100}%`;
  if (loan?.key === 'drawYear') return `${value}年度`;
  if (loan && ['termYears', 'graceYears'].includes(loan.key)) return `${value}年`;
  if (loan?.key === 'drawMonth') return `${value}月`;
  if (field === 'targetYear') return `${value}年度`;
  if (field === 'taxRate' || field === 'arRatio' || field === 'inventoryRatio' || field === 'apRatio') return `${(value * 100).toLocaleString('ja-JP')}%`;
  const yen = `${Math.abs(Math.round(value)).toLocaleString('ja-JP')}円`;
  if (field === 'scenarioRevenueYen' || field === 'scenarioOperatingIncomeYen') return `${value < 0 ? '▲' : value > 0 ? '+' : ''}${yen}（直近実績からの増減）`;
  return `${Math.round(value).toLocaleString('ja-JP')}円`;
}

export function loanFieldOf(field: string): { bucket: 'new' | 'existing'; id: string; key: string } | null {
  const m = field.match(/^loan:(new|existing):([A-Za-z0-9_-]{1,100}):(annualRate|amountYen|balanceYen|termYears|graceYears|drawYear|drawMonth)$/);
  return m ? { bucket: m[1] as 'new' | 'existing', id: m[2], key: m[3] } : null;
}
export function validLoanValue(key: string, value: number): boolean {
  if (!Number.isFinite(value) || value < 0) return false;
  if (key === 'annualRate') return value <= 1;
  if (key === 'amountYen' || key === 'balanceYen') return Number.isSafeInteger(value) && value <= 1e15;
  if (!Number.isInteger(value)) return false;
  if (key === 'drawYear') return value >= 2000 && value <= 2100;
  if (key === 'drawMonth') return value >= 1 && value <= 12;
  return key === 'termYears' ? value >= 1 && value <= 50 : key === 'graceYears' && value <= 50;
}
