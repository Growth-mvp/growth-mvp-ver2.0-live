/* 経営点検と進行の判断に使う、STAGE5・6の入力を保存済みの戦略から読む（読み取りのみ・AIは呼ばない）。 */
import { getFullStrategyDataByStrategyId } from '@/utils/supabase/strategy';
import { normalizeStrategyData } from '@/utils/supabase/normalize';
import { stage6PlanDepartments } from '@/lib/cascade/projectLifecycle';
import type { Department } from '@/types/strategy';
import { riskInputsOf, type RiskInputs } from './companionRiskSource';
import { filterDepartmentsForScope, isCompanyWideScope, type CompanionScope } from './companionScope';

type AdminClient = Parameters<typeof getFullStrategyDataByStrategyId>[2];

export type LoadRiskInputsResult =
  | { ok: true; inputs: RiskInputs }
  | { ok: false; status: 404 | 500; error: 'strategy not found' | 'facts_failed' };

/* 全社以外の範囲では、財務・全社目標を入力に含めない（判断材料不足として扱う） */
export async function loadRiskInputs(
  admin: AdminClient,
  companyId: string,
  strategyId: string,
  now: Date,
  scope: CompanionScope = { kind: 'COMPANY' },
): Promise<LoadRiskInputsResult> {
  const { data: row, error } = await getFullStrategyDataByStrategyId(strategyId, companyId, admin);
  if (error || !row) return { ok: false, status: 404, error: 'strategy not found' };
  const strategy = normalizeStrategyData(row) as unknown as Record<string, unknown>;
  const companyWide = isCompanyWideScope(scope);
  try {
    const inputs = riskInputsOf({
      csvFinanceData: companyWide ? strategy.csvFinanceData : undefined,
      companyId,
      financePL: companyWide ? strategy.financePL : undefined,
      financeBS: companyWide ? strategy.financeBS : undefined,
      departments: filterDepartmentsForScope(stage6PlanDepartments(strategy.departments) as Department[], scope),
      fiscalYearEnd: strategy.fiscalYearEnd as string | undefined,
      currentYear: now.getFullYear(),
      companyTargets: companyWide ? strategy.companyTargets : undefined,
      now,
    });
    return { ok: true, inputs };
  } catch (e: any) {
    console.error('[companion-risk] FACTS_FAILED', { message: e?.message });
    return { ok: false, status: 500, error: 'facts_failed' };
  }
}
