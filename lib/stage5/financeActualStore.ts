import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import { financeActualKeyOf, type FinanceActualChange, type FinanceActualProject } from '@/lib/stage5/financeActuals';
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import { supabase } from '@/utils/supabase/client';

export type FinanceActualWriteResult = { ok: true } | { ok: false; message: string };

const CHANGED = '会社または戦略が切り替わったため、保存されませんでした。画面を読み込み直してから、もう一度お試しください。';

type FinanceScope = { companyId: string; strategyId: string; projectId: string; userId: string };

/** 一回の保存で同じ案件の月次実績を更新する。競合時は最新版に対して項目ごとの変更前の値も照合する。 */
export async function writeFinanceActualBatch(scope: FinanceScope, changes: readonly FinanceActualChange[]): Promise<FinanceActualWriteResult> {
  const before = useStrategyStore.getState();
  if (before.pendingCompanyId || before.companyId !== scope.companyId || before.strategyId !== scope.strategyId) {
    return { ok: false, message: CHANGED };
  }
  const who = useUserStore.getState();
  if (!scope.userId || who.user?.id !== scope.userId || (who.role !== 'manager' && who.role !== 'admin')) {
    return { ok: false, message: '財務実績の編集には管理者または管理職の権限が必要です。' };
  }
  const departments = before.departments as Array<{ projects?: FinanceActualProject[] }>;
  const loc = locateProject(departments, scope.projectId);
  if (!loc.ok) return { ok: false, message: '対象の施策を特定できませんでした。' };
  const actuals = departments[loc.di].projects?.[loc.pi]?.financeActuals ?? [];
  const checked = changes.map((change) => ({
    ...change,
    expectedBeforeKey: change.expectedBeforeKey ?? financeActualKeyOf(actuals.find((a) => a.itemKey === change.itemKey && a.ym === change.ym)),
  }));
  let saved: { ok?: boolean; revision?: number; departments?: unknown[]; snapshot?: Record<string, unknown>; error?: string };
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return { ok: false, message: 'ログイン状態を確認してください。' };
    const response = await fetch('/api/stage5/finance-actuals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ companyId: scope.companyId, strategyId: scope.strategyId, projectId: scope.projectId, changes: checked }),
    });
    saved = await response.json();
  } catch {
    return { ok: false, message: '実績を保存できませんでした。もう一度お試しください。' };
  }
  if (saved.ok && typeof saved.revision === 'number' && Array.isArray(saved.departments)) {
    const now = useStrategyStore.getState();
    if (now.companyId === scope.companyId && now.strategyId === scope.strategyId && !now.pendingCompanyId &&
        (now.revision == null || now.revision <= saved.revision)) {
      now.syncPartialSave({ departments: saved.departments, revision: saved.revision, snapshot: saved.snapshot });
    }
    return { ok: true };
  }
  if (saved.error === 'revision_conflict' || saved.error === 'actual-conflict') {
    return { ok: false, message: '他の更新と競合しました。画面を再読み込みしてから、もう一度お試しください。' };
  }
  if (saved.error === 'month-refused') return { ok: false, message: '中止した月より後の実績は登録できません。' };
  return { ok: false, message: '実績を保存できませんでした。対象年月、金額、編集権限を確認してください。' };
}
