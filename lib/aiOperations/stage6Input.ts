import { parseYenAmounts } from './instruction';

export type Stage6InputField =
  | 'targetRevenueYen' | 'targetOperatingIncomeYen' | 'targetYear'
  | 'minCashYen' | 'taxRate' | 'depreciationYen' | 'arRatio' | 'inventoryRatio' | 'apRatio'
  | 'scenarioRevenueYen' | 'scenarioOperatingIncomeYen';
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
export function parseStage6Input(text: string): Stage6Input | null {
  const t = text.normalize('NFKC').trim().replace(/[。.]$/, '');
  if (/[?？]|たい|考え|検討|かな|でしょう/.test(t) || !/(?:STAGE6|ステージ6|試算|シミュレーション)/i.test(t)) return null;
  if (!/(?:設定|変更|修正|にして)(?:して|してください)?$/.test(t)) return null;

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
  if (field === 'targetYear') return `${value}年度`;
  if (field === 'taxRate' || field === 'arRatio' || field === 'inventoryRatio' || field === 'apRatio') return `${(value * 100).toLocaleString('ja-JP')}%`;
  const yen = `${Math.abs(Math.round(value)).toLocaleString('ja-JP')}円`;
  if (field === 'scenarioRevenueYen' || field === 'scenarioOperatingIncomeYen') return `${value < 0 ? '▲' : value > 0 ? '+' : ''}${yen}（直近実績からの増減）`;
  return `${Math.round(value).toLocaleString('ja-JP')}円`;
}
