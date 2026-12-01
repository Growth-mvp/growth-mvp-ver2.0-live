/* ストアの値から、伴走の判定に使う状態を作る（読み取りのみ）。
 * 読み込みが完了していない・失敗した・画面と保存データの会社が一致しない場合は ready=false とし、判定しない。 */

import type { CompanionRole, CompanionSnapshot } from './companionEngine';
import type { ProgressFacts } from './companionProgressFacts';

export type CompanionStoreFacts = {
  /** 保存済みのSTAGE2〜4の状態。取得できていない・古い会社の結果なら null（不明） */
  progress: ProgressFacts | null;
  restoreReady: boolean;
  loaded: boolean;
  fetching: boolean;
  hasLoadError: boolean;
  storeCompanyId: string | null;
  strategyId: string | null;
  dirty: boolean;
  currentPath: string;
  companyName: string | undefined;
  financePL: unknown;
  stage1Issues: unknown;
  answers12: unknown;
  finalStory: unknown;
  finalStoryDraft: unknown;
  finalStoryEdited: unknown;
  finalStoryFinal: unknown;
  departments: unknown;
  userId: string | null;
  userCompanyId: string | null;
  role: CompanionRole | null;
};

const hasText = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
const nonEmptyArray = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

function financeEntered(rows: unknown): boolean {
  if (!Array.isArray(rows)) return false;
  return rows.some((r) => {
    if (!r || typeof r !== 'object') return false;
    const row = r as { revenue?: unknown; operatingIncome?: unknown };
    return (typeof row.revenue === 'number' && Number.isFinite(row.revenue))
      || (typeof row.operatingIncome === 'number' && Number.isFinite(row.operatingIncome));
  });
}

function answered(answers: unknown): boolean {
  return Array.isArray(answers)
    && answers.some((a) => a && typeof a === 'object' && hasText((a as { answer?: unknown }).answer));
}

function departmentStats(departments: unknown): { departmentCount: number; projectCount: number } {
  const depts = Array.isArray(departments) ? departments.filter((d) => d && typeof d === 'object') as { projects?: unknown }[] : [];
  const projectCount = depts.reduce((n, d) => n + (Array.isArray(d.projects) ? d.projects.length : 0), 0);
  return { departmentCount: depts.length, projectCount };
}

export function buildCompanionSnapshot(f: CompanionStoreFacts): CompanionSnapshot {
  const ready = f.restoreReady
    && f.loaded
    && !f.fetching
    && !f.hasLoadError
    && hasText(f.strategyId)
    && hasText(f.storeCompanyId)
    && f.storeCompanyId === f.userCompanyId
    && f.role !== null
    && Array.isArray(f.financePL)
    && Array.isArray(f.stage1Issues)
    && Array.isArray(f.departments);

  const dept = departmentStats(f.departments);
  const stage2Generated = nonEmptyArray(f.finalStory) || nonEmptyArray(f.finalStoryFinal);
  return {
    ready,
    companyId: f.storeCompanyId ?? '',
    strategyId: f.strategyId ?? '',
    role: f.role,
    currentPath: f.currentPath,
    dirty: f.dirty,
    companyNameEntered: hasText(f.companyName),
    financeEntered: financeEntered(f.financePL),
    issueCount: Array.isArray(f.stage1Issues) ? f.stage1Issues.length : 0,
    stage2Started: answered(f.answers12) || stage2Generated
      || nonEmptyArray(f.finalStoryDraft) || nonEmptyArray(f.finalStoryEdited),
    stage2Generated,
    stage2Known: f.progress !== null && f.progress.stage2 !== 'unknown',
    stage2Confirmed: f.progress?.stage2 === 'confirmed',
    stage2Pending: f.progress?.stage2Pending ?? false,
    departmentCount: dept.departmentCount,
    projectCount: dept.projectCount,
    stage3Status: f.progress?.stage3 ?? 'unknown',
    stage4Plans: f.progress?.plans ?? null,
    execution: f.progress?.execution ?? null,
  };
}
