import { parseYenAmounts } from './instruction';

export type Stage6InputField = 'targetRevenueYen' | 'targetOperatingIncomeYen' | 'targetYear';
export type Stage6Input = { field: Stage6InputField; value: number; label: string };

const TARGET_LABEL: Record<Stage6InputField, string> = {
  targetRevenueYen: '目標売上',
  targetOperatingIncomeYen: '目標営業利益',
  targetYear: '目標年度',
};

/** STAGE6の主要目標だけを明示指示から読む。相談・曖昧な条件は操作にしない。 */
export function parseStage6Input(text: string): Stage6Input | null {
  const t = text.normalize('NFKC').trim().replace(/[。.]$/, '');
  if (/[?？]|たい|考え|検討|かな|でしょう/.test(t) || !/(?:STAGE6|ステージ6|試算|シミュレーション)/i.test(t)) return null;
  if (!/(?:設定|変更|修正|にして)(?:して|してください)?$/.test(t)) return null;

  const year = t.match(/(?:目標年度|目標年)を?\s*((?:20)\d{2})\s*年度?(?:に)?(?:設定|変更|修正|にして)(?:して|してください)?$/);
  if (year) {
    const value = Number(year[1]);
    if (value < 2000 || value > 2100) return null;
    return { field: 'targetYear', value, label: TARGET_LABEL.targetYear };
  }

  const field = /営業利益目標|目標営業利益/.test(t)
    ? 'targetOperatingIncomeYen'
    : /売上目標|目標売上/.test(t) ? 'targetRevenueYen' : null;
  if (!field) return null;
  const amounts = parseYenAmounts(t);
  if (amounts.length !== 1 || amounts[0] < 0 || amounts[0] > 1e15) return null;
  return { field, value: amounts[0], label: TARGET_LABEL[field] };
}

export function stage6RawValue(csvFinanceData: unknown, field: Stage6InputField, currentCompanyId?: string | null): number | null {
  if (!csvFinanceData || typeof csvFinanceData !== 'object' || Array.isArray(csvFinanceData)) return null;
  const snapshot = (csvFinanceData as Record<string, unknown>).financePlanAssumptions;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  if (currentCompanyId && (snapshot as Record<string, unknown>).companyId !== currentCompanyId) return null;
  const cashFlow = (snapshot as Record<string, unknown>).cashFlow;
  if (!cashFlow || typeof cashFlow !== 'object' || Array.isArray(cashFlow)) return null;
  const value = (cashFlow as Record<string, unknown>)[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function stage6DisplayValue(field: Stage6InputField, value: number | null): string {
  if (value === null) return '未設定';
  if (field === 'targetYear') return `${value}年度`;
  return `${Math.round(value).toLocaleString('ja-JP')}円`;
}
