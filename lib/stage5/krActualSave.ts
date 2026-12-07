'use client';

/* STAGE5：KPI・KRの実績を保存する（画面の手入力と、相談の承認が同じ判定・同じ保存を通す）。
 * 画面の表示を先に更新し、保存に失敗したら元に戻す。保存は部分保存（版番号の照合つき）。
 * 判定は、版番号の競合の再試行のたびに、再取得した施策（担当者・中止）と計画（開始）で行う。 */
import { useStrategyStore } from '@/store/strategyStore';
import { strategyPartialIo } from '@/utils/supabase/strategyPartial';
import { krSaveOutcome } from '@/lib/strategy/krSaveOutcome';
import { planStore } from '@/lib/aiOperations/stage4Client';
import { applyKrActualToDepartments, locateProject, patchStrategyDepartments } from './partialStrategyWrite';
import { krLocateMessage, recordKrActual, revertKrActual } from './krActual';
import { assigneeOf, KR_DENIAL_MESSAGE, krActualDenial, periodOf, stopYmOf, type KrActor, type KrDenial } from './krActualPolicy';
import type { KrActual, KRStructured } from '@/types/strategy';

export type KrSaveResult = { ok: true } | { ok: false; error: string; denied?: boolean };

type DeptNode = { projects?: Array<{ id?: unknown; okrsV2?: unknown }> } & Record<string, unknown>;
type StoreShape = { departments?: DeptNode[]; companyId?: unknown; strategyId?: unknown; version?: number };

const storeNow = (): StoreShape => useStrategyStore.getState() as unknown as StoreShape;

function writeOkrsV2At(departmentIndex: number, projectIndex: number, next: KRStructured[]) {
  useStrategyStore.setState((prev) => {
    const s = prev as unknown as StoreShape;
    const departments = [...(s.departments ?? [])];
    const dept = { ...departments[departmentIndex] };
    const projects = [...(dept.projects ?? [])];
    projects[projectIndex] = { ...projects[projectIndex], okrsV2: next };
    dept.projects = projects;
    departments[departmentIndex] = dept;
    return { departments, version: (s.version ?? 0) + 1 } as never;
  });
}

/** 判定の理由（保存しなかった理由）を、画面の文言にする。サーバー（理由のみ）と保存処理（denied:で始まる）の両方を受ける */
export function krSaveDenialMessage(reason: string): string | null {
  const bare = reason.startsWith('denied:') ? reason.slice('denied:'.length) : reason;
  if (bare === 'not-assignee' || bare === 'not-started' || bare === 'after-stop') return KR_DENIAL_MESSAGE[bare];
  if (bare === 'project-missing') return '案件を正式データで確認できませんでした。画面を再読み込みしてください。';
  if (bare === 'plan-unavailable') return '実行計画を確認できませんでした。時間をおいて、もう一度お試しください。';
  return null;
}

export async function saveKrActualAt(args: {
  departmentIndex: number;
  projectIndex: number;
  krId: string;
  actual: KrActual;
  actor: KrActor;
}): Promise<KrSaveResult> {
  const { departmentIndex, projectIndex, krId, actual, actor } = args;
  const current = storeNow().departments?.[departmentIndex]?.projects?.[projectIndex]?.okrsV2;
  const result = recordKrActual(current, krId, actual);
  if (!result.ok) return { ok: false, error: krLocateMessage(result.reason) };
  const beforeKr = (current as KRStructured[]).find((k) => k.id === krId);
  writeOkrsV2At(departmentIndex, projectIndex, result.next);

  const store = storeNow();
  const projectId = String(store.departments?.[departmentIndex]?.projects?.[projectIndex]?.id ?? '').trim();
  const companyId = String(store.companyId ?? '');
  const strategyId = String(store.strategyId ?? '');
  const asOfYm = actual.asOf.slice(0, 7);

  const saved = await patchStrategyDepartments(strategyPartialIo, {
    companyId,
    actorId: actor.userId,
    apply: async (departments) => {
      const loc = locateProject(departments, projectId);
      if (!loc.ok) return { ok: false, reason: 'project-missing' };
      const project = ((departments as Array<{ projects?: unknown[] }>)[loc.di]?.projects ?? [])[loc.pi];
      const plan = await planStore().load(
        { userId: actor.userId, memberships: [{ companyId, role: actor.role ?? 'member' }] },
        { companyId, strategyId, projectId },
      );
      if (plan.status === 'FAILED' || plan.status === 'DENIED' || plan.status === 'UNAVAILABLE' || plan.status === 'DISABLED') {
        return { ok: false, reason: 'plan-unavailable' };
      }
      const started = plan.status === 'FOUND' && plan.record.startInfo != null;
      const denial: KrDenial | null = krActualDenial(
        actor,
        { assigneeUserId: assigneeOf(project), started, stopYm: stopYmOf(project) },
        asOfYm,
      );
      if (denial) return { ok: false, reason: `denied:${denial}` };
      return applyKrActualToDepartments(departments, { projectId, krId, actual });
    },
  });
  if (saved.ok) {
    useStrategyStore.getState().syncPartialSave({ departments: saved.departments, revision: saved.revision, snapshot: saved.snapshot });
    return { ok: true };
  }
  if (beforeKr) {
    const now = storeNow();
    const loc = locateProject(now.departments ?? [], projectId);
    if (loc.ok) {
      const latest = now.departments?.[loc.di]?.projects?.[loc.pi]?.okrsV2;
      const reverted = revertKrActual(latest, krId, beforeKr);
      if (reverted) writeOkrsV2At(loc.di, loc.pi, reverted);
    }
  }
  if (saved.reason.startsWith('denied:') || saved.reason === 'project-missing' || saved.reason === 'plan-unavailable') {
    return { ok: false, error: krSaveDenialMessage(saved.reason) ?? '保存できませんでした。', denied: true };
  }
  const failure = krSaveOutcome(
    saved.reason === 'revision_conflict' ? { ok: false, code: 'REVISION_CONFLICT' } : { ok: false, reason: saved.reason },
  );
  return { ok: false, error: failure.ok ? '保存に失敗しました。もう一度お試しください。' : failure.message };
}

/** 相談の入力案を作るときの確認（同じ判定を、保存の前に先に示す。保存の確認は別に行う） */
export async function krActualFactsForPlan(args: { companyId: string; strategyId: string; projectId: string; actor: KrActor }) {
  const plan = await planStore().load(
    { userId: args.actor.userId, memberships: [{ companyId: args.companyId, role: args.actor.role ?? 'member' }] },
    { companyId: args.companyId, strategyId: args.strategyId, projectId: args.projectId },
  );
  if (plan.status === 'FAILED' || plan.status === 'DENIED' || plan.status === 'UNAVAILABLE' || plan.status === 'DISABLED') {
    return { ok: false as const };
  }
  if (plan.status !== 'FOUND') return { ok: true as const, started: false, period: null };
  return { ok: true as const, started: plan.record.startInfo != null, period: periodOf(plan.record.aiDraft) };
}
