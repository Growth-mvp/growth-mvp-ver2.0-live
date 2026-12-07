import { nextRecord, progressOf, sameProgress, type ActionProgressPatch } from '@/lib/stage5/actionProgress';
import { recordKrActual } from '@/lib/stage5/krActual';
import { canChangeFinanceActual, financeActualItemsOf, financeActualKeyOf, isValidFinanceActualChange, upsertFinanceActual, type FinanceActualChange, type FinanceActualProject } from '@/lib/stage5/financeActuals';
import { actualMonthRefusal, isListedOnExecution } from '@/lib/stage5/stoppedActuals';
import type { FinanceActualEntry, FinanceActualRevision, KrActual } from '@/types/strategy';

export type StoredRow = { id: string; revision: number; departments: unknown[]; snapshot?: Record<string, unknown> };

export type StrategyIo = {
  read: (companyId: string) => Promise<{ row: StoredRow | null; error: unknown }>;
  write: (args: {
    companyId: string;
    rowId: string;
    expectedRevision: number;
    departments: unknown[];
    actorId: string;
  }) => Promise<{ row: StoredRow | null; error: unknown }>;
};

export type ApplyResult = { ok: true; departments: unknown[] } | { ok: false; reason: string };

export type PatchOutcome =
  | { ok: true; revision: number; departments: unknown[]; snapshot?: Record<string, unknown> }
  | { ok: false; reason: 'read_failed' | 'row_not_found' | 'write_failed' | 'revision_conflict' | string };

type StoredProject = Record<string, unknown> & { id?: unknown };
type StoredDepartment = Record<string, unknown> & { projects?: unknown };

function projectsOf(dept: unknown): unknown[] {
  const projects = (dept as StoredDepartment | null)?.projects;
  return Array.isArray(projects) ? projects : [];
}

export function locateProject(
  departments: unknown[],
  projectId: string,
): { ok: true; di: number; pi: number } | { ok: false; reason: string } {
  const id = projectId.trim();
  if (!id) return { ok: false, reason: 'project-missing-id' };

  const hits: Array<{ di: number; pi: number }> = [];
  departments.forEach((dept, di) => {
    projectsOf(dept).forEach((project, pi) => {
      const pid = (project as StoredProject | null)?.id;
      if (typeof pid === 'string' && pid.trim() === id) hits.push({ di, pi });
    });
  });
  if (hits.length === 0) return { ok: false, reason: 'project-not-found' };
  if (hits.length > 1) return { ok: false, reason: 'project-ambiguous' };
  return { ok: true, ...hits[0] };
}

function replaceProject(
  departments: unknown[],
  di: number,
  pi: number,
  update: (project: StoredProject) => StoredProject,
): unknown[] {
  return departments.map((dept, i) => {
    if (i !== di) return dept;
    return {
      ...(dept as StoredDepartment),
      projects: projectsOf(dept).map((project, j) => (j === pi ? update(project as StoredProject) : project)),
    };
  });
}

export function applyKrActualToDepartments(
  departments: unknown[],
  input: { projectId: string; krId: string; actual: KrActual },
): ApplyResult {
  const loc = locateProject(departments, input.projectId);
  if (!loc.ok) return loc;
  const project = projectsOf(departments[loc.di])[loc.pi] as StoredProject;
  const recorded = recordKrActual(project.okrsV2, input.krId, input.actual);
  if (!recorded.ok) return { ok: false, reason: recorded.reason };
  return {
    ok: true,
    departments: replaceProject(departments, loc.di, loc.pi, (p) => ({ ...p, okrsV2: recorded.next })),
  };
}

export function applyActionProgressToDepartments(
  departments: unknown[],
  input: { projectId: string; actionKey: string; patch: ActionProgressPatch; nowIso: string; userId: string; expectedResult?: string },
): ApplyResult {
  const loc = locateProject(departments, input.projectId);
  if (!loc.ok) return loc;
  const project = projectsOf(departments[loc.di])[loc.pi] as StoredProject;
  const existing = progressOf(project)[input.actionKey];
  if (input.expectedResult !== undefined && (existing?.result ?? '') !== input.expectedResult) {
    return { ok: false, reason: 'progress-conflict' };
  }
  const record = nextRecord({ existing, patch: input.patch, nowIso: input.nowIso, userId: input.userId });
  if (sameProgress(existing, record)) return { ok: true, departments };
  return {
    ok: true,
    departments: replaceProject(departments, loc.di, loc.pi, (p) => ({
      ...p,
      executionProgress: { ...progressOf(p), [input.actionKey]: record },
    })),
  };
}

export function applyWorkProgressToDepartments(
  departments: unknown[],
  input: { projectId: string; pct: number | undefined },
): ApplyResult {
  if (input.pct !== undefined && (!Number.isFinite(input.pct) || input.pct < 0 || input.pct > 100)) {
    return { ok: false, reason: 'invalid-value' };
  }
  const loc = locateProject(departments, input.projectId);
  if (!loc.ok) return loc;
  return {
    ok: true,
    departments: replaceProject(departments, loc.di, loc.pi, (p) => {
      const next: StoredProject = { ...p };
      if (input.pct === undefined) delete next.workProgressPct;
      else next.workProgressPct = input.pct;
      return next;
    }),
  };
}

export function applyFinanceActualToDepartments(
  departments: unknown[],
  input: { projectId: string; itemKey: string; ym: string; amountYen: number; note?: string; nowIso: string; expectedBeforeKey?: string },
): ApplyResult {
  const loc = locateProject(departments, input.projectId);
  if (!loc.ok) return loc;
  if (input.expectedBeforeKey !== undefined) {
    const project = projectsOf(departments[loc.di])[loc.pi] as StoredProject;
    const existing = (Array.isArray(project.financeActuals) ? project.financeActuals : [])
      .find((entry) => (entry as { itemKey?: unknown; ym?: unknown }).itemKey === input.itemKey && (entry as { ym?: unknown }).ym === input.ym);
    if (financeActualKeyOf(existing as FinanceActualEntry | undefined) !== input.expectedBeforeKey) {
      return { ok: false, reason: 'actual-conflict' };
    }
  }
  return {
    ok: true,
    departments: replaceProject(departments, loc.di, loc.pi, (p) => ({
      ...p,
      financeActuals: upsertFinanceActual(p.financeActuals as FinanceActualEntry[] | undefined, input),
    })),
  };
}

export function applyFinanceActualBatch(
  departments: unknown[],
  input: { projectId: string; changes: readonly FinanceActualChange[]; nowIso: string; actorId: string },
): ApplyResult {
  const loc = locateProject(departments, input.projectId);
  if (!loc.ok) return loc;
  const project = projectsOf(departments[loc.di])[loc.pi] as FinanceActualProject;
  if (!isListedOnExecution(project)) return { ok: false, reason: 'project-excluded' };
  const items = financeActualItemsOf(project);
  let actuals = project.financeActuals ?? [];
  const history: FinanceActualRevision[] = [...(project.financeActualHistory ?? [])];
  const seen = new Set<string>();
  for (const change of input.changes) {
    const key = JSON.stringify([change.itemKey, change.ym]);
    if (seen.has(key)) return { ok: false, reason: 'invalid-value' };
    seen.add(key);
    if (!isValidFinanceActualChange(change)) return { ok: false, reason: 'invalid-value' };
    const item = items.find((i) => i.itemKey === change.itemKey);
    if (!item || (change.amountYen !== null && !canChangeFinanceActual(item, change.ym))) return { ok: false, reason: 'item-missing' };
    if (change.amountYen !== null && actualMonthRefusal(project, change.ym)) return { ok: false, reason: 'month-refused' };
    const matches = actuals.filter((a) => a.itemKey === change.itemKey && a.ym === change.ym);
    if (financeActualKeyOf(matches[0]) !== change.expectedBeforeKey) return { ok: false, reason: 'actual-conflict' };
    for (const previous of matches) {
      history.push({ previous, changedBy: input.actorId, changedAt: input.nowIso, action: change.amountYen === null ? 'DELETE' : 'UPDATE' });
    }
    actuals = change.amountYen === null
      ? actuals.filter((a) => !matches.includes(a))
      : upsertFinanceActual(actuals, { ...change, amountYen: change.amountYen, nowIso: input.nowIso, actorId: input.actorId });
  }
  return {
    ok: true,
    departments: replaceProject(departments, loc.di, loc.pi, (p) => ({ ...p, financeActuals: actuals, financeActualHistory: history })),
  };
}

function isRevisionConflictError(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return e?.code === 'PT409' && typeof e.message === 'string' && e.message.includes('strategy_revision_changed');
}

export async function patchStrategyDepartments(
  io: StrategyIo,
  input: {
    companyId: string;
    actorId: string;
    rowId?: string;
    /* 版番号の競合で再試行するたびに、再取得した内容で呼ばれる（判定は毎回やり直す） */
    apply: (departments: unknown[]) => ApplyResult | Promise<ApplyResult>;
    maxAttempts?: number;
  },
): Promise<PatchOutcome> {
  const maxAttempts = input.maxAttempts ?? 3;
  if (!input.companyId || !input.actorId) return { ok: false, reason: 'missing_scope' };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const read = await io.read(input.companyId);
    if (read.error) return { ok: false, reason: 'read_failed' };
    if (!read.row || (input.rowId && read.row.id !== input.rowId)) return { ok: false, reason: 'row_not_found' };

    const applied = await input.apply(read.row.departments);
    if (!applied.ok) return { ok: false, reason: applied.reason };

    const written = await io.write({
      companyId: input.companyId,
      rowId: read.row.id,
      expectedRevision: read.row.revision,
      departments: applied.departments,
      actorId: input.actorId,
    });
    if (written.error) {
      if (isRevisionConflictError(written.error)) continue;
      return { ok: false, reason: 'write_failed' };
    }
    if (written.row) return {
      ok: true,
      revision: written.row.revision,
      departments: written.row.departments,
      ...(written.row.snapshot ? { snapshot: written.row.snapshot } : {}),
    };
  }
  return { ok: false, reason: 'revision_conflict' };
}
