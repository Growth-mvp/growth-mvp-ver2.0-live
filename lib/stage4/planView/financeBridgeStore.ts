import { applyProjectImpactPatch } from '@/lib/okr/projectImpactPatch';
import { useStrategyStore } from '@/store/strategyStore';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';
import { planFinanceEffectWrite, type FinanceWriteAction } from './financeBridge';
import { sameJson } from '@/lib/strategy/departmentsMerge';

export type FinanceWriteResult =
  | { ok: true; outcome: string; revision?: number }
  | { ok: false; message: string };

type Found = {
  dIdx: number;
  pIdx: number;
  project: {
    financeEffect?: FinanceEffect;
    financeEffects?: FinanceEffect[];
    executionHumanInvestments?: ExecutionHumanInvestment[];
    planStatus?: string;
  };
};

/** 安定IDで施策の位置を探す。同じIDが複数ある場合は特定できないため null */
export function findProjectPositionById(departments: unknown, projectId: string): Found | null {
  if (!projectId || !Array.isArray(departments)) return null;
  let found: Found | null = null;
  let count = 0;
  departments.forEach((dept: any, dIdx: number) => {
    (Array.isArray(dept?.projects) ? dept.projects : []).forEach((project: any, pIdx: number) => {
      if (String(project?.id ?? '') !== projectId) return;
      count += 1;
      found = { dIdx, pIdx, project };
    });
  });
  return count === 1 ? found : null;
}

const CHANGED = '会社または戦略が切り替わったため、保存されませんでした。画面を読み込み直してから、もう一度お試しください。';
const SWITCH_REASONS = new Set(['scope_changed', 'company_switching', 'company_scope_missing']);
const SKIPPED_MESSAGES: Record<string, string> = {
  revision_anomaly: '版の整合性を確認できないため、保存を止めています。画面を読み直してから、もう一度お試しください。',
  pending_queued: '前の保存が終わってから、もう一度お試しください。',
};

/**
 * 施策の財務効果を、既存の確認ロジック（ガード）と既存の保存（saveStrategyData）で書く。
 * 保存に失敗したら、操作した施策の項目だけを、後続編集がない場合に限り戻す。
 * STAGE3のKPI・業績前提には触れない。
 */
export async function writeFinanceEffectToProject(args: {
  companyId: string;
  strategyId: string;
  projectId: string;
  candidate: FinanceEffect;
  action: FinanceWriteAction;
}): Promise<FinanceWriteResult> {
  const before = useStrategyStore.getState() as any;
  if (before.pendingCompanyId || before.companyId !== args.companyId || before.strategyId !== args.strategyId) {
    return { ok: false, message: CHANGED };
  }
  const found = findProjectPositionById(before.departments, args.projectId);
  if (!found) return { ok: false, message: '対象の施策を特定できないため、保存しませんでした。一覧を読み直してください。' };

  const plan = planFinanceEffectWrite({
    primary: found.project.financeEffect,
    additional: found.project.financeEffects,
    candidate: args.candidate,
    action: args.action,
    nowIso: new Date().toISOString(),
  });
  if (!plan.ok) return { ok: false, message: plan.reason };
  if (Object.keys(plan.patch).length === 0) return { ok: true, outcome: plan.outcome };

  const prevProject = found.project as Record<string, unknown>;
  const prevImpacts = before.projectTargetImpacts;
  useStrategyStore.setState((st: any) => applyProjectImpactPatch(st, found.dIdx, found.pIdx, plan.patch));
  const applied = useStrategyStore.getState() as any;
  const appliedPosition = findProjectPositionById(applied.departments, args.projectId);
  const appliedProject = appliedPosition
    ? applied.departments[appliedPosition.dIdx].projects[appliedPosition.pIdx] as Record<string, unknown>
    : null;
  const result: any = await (useStrategyStore.getState() as any).saveStrategyData({ reason: 'stage4_finance_effect', force: true });

  if (result?.ok) return { ok: true, outcome: plan.outcome, revision: result.revision };

  const now = useStrategyStore.getState() as any;
  if (!result?.skipped && now.companyId === args.companyId && now.strategyId === args.strategyId) {
    const position = findProjectPositionById(now.departments, args.projectId);
    if (position && appliedProject) {
      const currentProject = position.project as Record<string, unknown>;
      const restore: Record<string, unknown> = {};
      const remove: string[] = [];
      for (const key of Object.keys(plan.patch)) {
        // 保存開始後に同じ項目が再編集されていたら、その編集を保持する。
        if (sameJson(currentProject[key], appliedProject[key])) {
          if (prevProject[key] === undefined) remove.push(key);
          else restore[key] = prevProject[key];
        }
      }
      const departments = [...now.departments];
      const dept = departments[position.dIdx];
      const projects = [...dept.projects];
      const nextProject = { ...currentProject, ...restore };
      for (const key of remove) delete nextProject[key];
      projects[position.pIdx] = nextProject;
      departments[position.dIdx] = { ...dept, projects };
      const patch: Record<string, unknown> = { departments };
      if (sameJson(now.projectTargetImpacts, applied.projectTargetImpacts)) patch.projectTargetImpacts = prevImpacts;
      useStrategyStore.setState(patch as never);
    }
  }
  if (result?.skipped) {
    if (SWITCH_REASONS.has(result.reason)) return { ok: false, message: CHANGED };
    return { ok: false, message: SKIPPED_MESSAGES[result.reason as string] ?? '保存されませんでした。もう一度お試しください。' };
  }
  return { ok: false, message: '財務効果を保存できませんでした。もう一度お試しください。' };
}
