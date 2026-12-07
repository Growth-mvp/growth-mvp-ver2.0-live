import { supabase } from '@/utils/supabase/client';
import type { StoredRow, StrategyIo } from '@/lib/stage5/partialStrategyWrite';
import { buildStateFromDbRow } from '@/utils/supabase/strategy';

const T_STRATEGY = 'strategy_data';

function toStoredRow(data: any | null): StoredRow | null {
  if (!data) return null;
  return {
    id: String(data.id),
    revision: Number(data.revision),
    departments: Array.isArray(data.departments) ? data.departments : [],
    snapshot: buildStateFromDbRow(data) as Record<string, unknown>,
  };
}

export const strategyPartialIo: StrategyIo = {
  async read(companyId) {
    const { data, error } = await supabase
      .from(T_STRATEGY)
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();
    if (error) return { row: null, error };
    return { row: toStoredRow(data), error: null };
  },

  async write({ companyId, rowId, expectedRevision, departments }) {
    // Direct UPDATE is intentionally revoked for authenticated clients. The RPC
    // derives the actor from auth.uid(), locks the row, checks revision, and only
    // permits the member's assigned actual/progress fields.
    const { data, error } = await supabase.rpc('save_strategy_departments_snapshot', {
      p_company_id: companyId,
      p_strategy_id: rowId,
      p_expected_revision: expectedRevision,
      p_departments: departments,
    });
    if (error) return { row: null, error };
    return { row: toStoredRow(data), error: null };
  },
};
