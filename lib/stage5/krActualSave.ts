'use client';

/* STAGE5：KPI・KRの実績を保存する（画面の入力と、相談の承認が同じ経路を通る）。
 * 画面の表示を先に更新し、保存に失敗したら元に戻す。保存は部分保存（版番号の照合つき）。 */
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import { strategyPartialIo } from '@/utils/supabase/strategyPartial';
import { krSaveOutcome } from '@/lib/strategy/krSaveOutcome';
import { applyKrActualToDepartments, patchStrategyDepartments } from './partialStrategyWrite';
import { krLocateMessage, recordKrActual, revertKrActual } from './krActual';
import type { KrActual, KRStructured } from '@/types/strategy';

export type KrSaveResult = { ok: true } | { ok: false; error: string };

type DeptNode = { projects?: Array<{ id?: unknown; okrsV2?: unknown }> } & Record<string, unknown>;
type StoreShape = { departments?: DeptNode[]; companyId?: unknown; version?: number };

const storeNow = (): StoreShape => useStrategyStore.getState() as unknown as StoreShape;

export async function saveKrActualAt(args: {
  departmentIndex: number;
  projectIndex: number;
  krId: string;
  actual: KrActual;
}): Promise<KrSaveResult> {
  const { departmentIndex: selectedDi, projectIndex: selectedPi, krId, actual } = args;
  const current = storeNow().departments?.[selectedDi]?.projects?.[selectedPi]?.okrsV2;
  const result = recordKrActual(current, krId, actual);
  if (!result.ok) return { ok: false, error: krLocateMessage(result.reason) };
  const beforeKr = (current as KRStructured[]).find((k) => k.id === krId);
  const writeOkrsV2 = (next: KRStructured[]) =>
    useStrategyStore.setState((prev) => {
      const s = prev as unknown as StoreShape;
      const departments = [...(s.departments ?? [])];
      const dept = { ...departments[selectedDi] };
      const projects = [...(dept.projects ?? [])];
      projects[selectedPi] = { ...projects[selectedPi], okrsV2: next };
      dept.projects = projects;
      departments[selectedDi] = dept;
      return { departments, version: (s.version ?? 0) + 1 } as never;
    });
  writeOkrsV2(result.next);

  const store = storeNow();
  const projectId = String(store.departments?.[selectedDi]?.projects?.[selectedPi]?.id ?? '').trim();
  const saved = await patchStrategyDepartments(strategyPartialIo, {
    companyId: String(store.companyId ?? ''),
    actorId: String(useUserStore.getState().user?.id ?? ''),
    apply: (departments) => applyKrActualToDepartments(departments, { projectId, krId, actual }),
  });
  if (saved.ok) {
    useStrategyStore.getState().syncPartialSave({ departments: saved.departments, revision: saved.revision });
    return { ok: true };
  }
  if (beforeKr) {
    const latest = storeNow().departments?.[selectedDi]?.projects?.[selectedPi]?.okrsV2;
    const reverted = revertKrActual(latest, krId, beforeKr);
    if (reverted) writeOkrsV2(reverted);
  }
  const failure = krSaveOutcome(
    saved.reason === 'revision_conflict' ? { ok: false, code: 'REVISION_CONFLICT' } : { ok: false, reason: saved.reason },
  );
  return { ok: false, error: failure.ok ? '保存に失敗しました。もう一度お試しください。' : failure.message };
}
