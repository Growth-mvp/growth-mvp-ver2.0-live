/* 経営点検と進行の判断に使う、STAGE5・6の入力を保存済みの戦略から読む（読み取りのみ・AIは呼ばない）。 */
import { getFullStrategyDataByStrategyId } from '@/utils/supabase/strategy';
import { normalizeStrategyData } from '@/utils/supabase/normalize';
import { stage6PlanDepartments } from '@/lib/cascade/projectLifecycle';
import { riskInputsOf, type RiskInputs } from './companionRiskSource';

type AdminClient = Parameters<typeof getFullStrategyDataByStrategyId>[2];

export type LoadRiskInputsResult =
  | { ok: true; inputs: RiskInputs }
  | { ok: false; status: 404 | 500; error: 'strategy not found' | 'facts_failed' };

export async function loadRiskInputs(
  admin: AdminClient,
  companyId: string,
  strategyId: string,
  now: Date,
): Promise<LoadRiskInputsResult> {
  const { data: row, error } = await getFullStrategyDataByStrategyId(strategyId, companyId, admin);
  if (error || !row) return { ok: false, status: 404, error: 'strategy not found' };
  const strategy = normalizeStrategyData(row) as unknown as Record<string, unknown>;
  try {
    const inputs = riskInputsOf({
      csvFinanceData: strategy.csvFinanceData,
      companyId,
      financePL: strategy.financePL,
      financeBS: strategy.financeBS,
      departments: stage6PlanDepartments(strategy.departments),
      fiscalYearEnd: strategy.fiscalYearEnd as string | undefined,
      currentYear: now.getFullYear(),
      companyTargets: strategy.companyTargets,
      now,
    });
    return { ok: true, inputs };
  } catch (e: any) {
    console.error('[companion-risk] FACTS_FAILED', { message: e?.message });
    return { ok: false, status: 500, error: 'facts_failed' };
  }
}
