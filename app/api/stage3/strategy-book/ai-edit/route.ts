import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { loadWorkspace, saveWorkspace } from '@/lib/server/stage3StrategyBook';
import { currentItemValues, type DeptProposalItem } from '@/lib/cascade/stage3Candidates';
import { markAnalysisOutdatedIfPlanChanged } from '@/lib/cascade/stage3Judgments';
import { verifyWorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import { logAuditEvent } from '@/lib/server/auditLog';

const Body = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  departmentName: z.string().trim().min(1).max(200),
  departmentKey: z.string().min(1).max(200),
  item: z.enum(['mission', 'strategicRole', 'missionDescription', 'currentPosition', 'keyIssues']).default('mission'),
  before: z.union([z.string().max(1000), z.array(z.string().max(1000)).max(50)]),
  after: z.string().trim().min(1).max(1000),
});

const jsonError = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

/** 許可した部門の文章項目だけをSTAGE3作業版へ保存する。正式な部門データは変更しない。 */
export async function POST(req: Request) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError(400, 'invalid_request');
    const body = parsed.data;
    const admin = getSupabaseAdmin();
    const access = await loadStrategyAccess(admin, req, body);
    if (!access.ok) return jsonError(access.status, access.error);
    if (!['admin', 'manager'].includes(access.access.role)) return jsonError(403, 'insufficient_role');
    if (access.access.revision !== body.expectedRevision) return jsonError(409, 'revision_changed');

    const departments = access.access.departments as Array<Record<string, unknown>>;
    const matches = departments.filter((d) => d.name === body.departmentName && departmentKeyOf(d) === body.departmentKey);
    if (matches.length !== 1) return jsonError(409, 'department_changed');
    const dept = matches[0];
    const item: DeptProposalItem = body.item;
    const currentValues = currentItemValues(dept, item);
    const itemKey = item;
    const rawCurrent = currentValues[itemKey];
    let baseValue: string | string[];
    let proposedValue: string | string[];
    const loaded = await loadWorkspace(admin, body.strategyId);
    if (!loaded.ok) return jsonError(loaded.status, loaded.error);
    const pending = loaded.workspace.state.selections.find((s) => s.departmentKey === body.departmentKey && s.item === item);
    if (item === 'keyIssues') {
      if (!Array.isArray(rawCurrent) || rawCurrent.some((value) => typeof value !== 'string') || !Array.isArray(body.before)) return jsonError(409, 'target_changed');
      const current = rawCurrent.map((value) => (value as string).trim()).filter(Boolean);
      if (JSON.stringify(current) !== JSON.stringify(body.before)) return jsonError(409, 'target_changed');
      const working = Array.isArray(pending?.proposed?.[itemKey]) ? (pending.proposed[itemKey] as string[]) : current;
      if (working.includes(body.after)) return jsonError(400, 'no_change');
      if (working.length >= 50) return jsonError(400, 'list_full');
      baseValue = Array.isArray(pending?.base?.[itemKey]) ? (pending.base[itemKey] as string[]) : current;
      proposedValue = [...working, body.after];
    } else {
      if (typeof rawCurrent !== 'string' || typeof body.before !== 'string') return jsonError(409, 'target_changed');
      const current = rawCurrent.trim();
      if (current !== body.before) return jsonError(409, 'target_changed');
      if (current === body.after) return jsonError(400, 'no_change');
      baseValue = current;
      proposedValue = body.after;
    }

    const base = { [itemKey]: baseValue };
    const selection = {
      departmentKey: body.departmentKey,
      departmentName: body.departmentName,
      item,
      proposed: { [itemKey]: proposedValue },
      base,
      decision: 'applied' as const,
    };
    const withSelection = {
      ...loaded.workspace.state,
      status: 'draft' as const,
      confirmed: null,
      selections: [
        ...loaded.workspace.state.selections.filter((s) => !(s.departmentKey === body.departmentKey && s.item === item)),
        selection,
      ],
    };
    const next = markAnalysisOutdatedIfPlanChanged(loaded.workspace.state, withSelection);
    const verified = verifyWorkspaceState(next, departments);
    if (!verified.ok) return jsonError(400, verified.error);
    const saved = await saveWorkspace(admin, {
      companyId: body.companyId,
      strategyId: body.strategyId,
      userId: access.access.userId,
      expectedVersion: loaded.workspace.version,
      state: verified.state,
    });
    if (!saved.ok) return jsonError(saved.status, saved.error);

    await logAuditEvent({
      companyId: body.companyId,
      actorUserId: access.access.userId,
      action: item === 'mission' ? 'stage3_ai_mission_draft_saved' : 'stage3_ai_work_field_draft_saved',
      targetType: 'strategy',
      targetId: body.strategyId,
      metadata: { departmentKey: body.departmentKey, version: saved.version, item },
    });
    return NextResponse.json({ ok: true, version: saved.version, state: verified.state });
  } catch {
    return jsonError(500, 'internal_error');
  }
}
