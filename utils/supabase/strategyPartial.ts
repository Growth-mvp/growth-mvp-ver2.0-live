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

  async write({ companyId, rowId, expectedRevision, departments, actorId }) {
    const { data, error } = await supabase
      .from(T_STRATEGY)
      .update({
        departments,
        updated_at: new Date().toISOString(),
        updated_by: actorId,
      })
      .eq('company_id', companyId)
      .eq('id', rowId)
      .eq('revision', expectedRevision)
      .select('*')
      .maybeSingle();
    if (error) return { row: null, error };
    return { row: toStoredRow(data), error: null };
  },
};
