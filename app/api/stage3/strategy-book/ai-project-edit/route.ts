import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace, saveWorkspace } from '@/lib/server/stage3StrategyBook';
import { departmentKeyOf } from '@/lib/cascade/stage3Adjustment';
import { projectTextOf } from '@/lib/cascade/stage3Confirm';
import { markAnalysisOutdatedIfPlanChanged } from '@/lib/cascade/stage3Judgments';
import { stableIdText, verifyWorkspaceState, type ProjectTextFields } from '@/lib/cascade/stage3StrategyBook';
import { editCandidateProject } from '@/lib/cascade/departmentManagement';
import { latestDraft } from '@/lib/cascade/stage3StrategyBook';
import { titleKey } from '@/lib/cascade/stage3Draft';
import { logAuditEvent } from '@/lib/server/auditLog';

const Body = z.object({
  companyId: z.string().uuid(), strategyId: z.string().uuid(), expectedRevision: z.number().int().min(0),
  departmentName: z.string().trim().min(1).max(200), departmentKey: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200), field: z.enum(['title', 'reason', 'hypothesis', 'description']),
  candidateVersion: z.number().int().min(0).optional(),
  before: z.string().max(2000), after: z.string().trim().min(1).max(2000),
});

const error = (status: number, code: string) => NextResponse.json({ ok: false, error: code }, { status });

/** 既存施策の文章だけをSTAGE3作業版へ保存する。正式データは確定API以外から変更しない。 */
export async function POST(req: Request) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return error(400, 'invalid_request');
    const body = parsed.data;
    if ((body.field === 'title' && body.after.length > 300) || body.after.length > 2000) return error(400, 'invalid_value');

    const admin = getSupabaseAdmin();
    const access = await loadStrategyAccess(admin, req, body);
    if (!access.ok) return error(access.status, access.error);
    if (!['admin', 'manager'].includes(access.access.role)) return error(403, 'insufficient_role');
    if (access.access.revision !== body.expectedRevision) return error(409, 'revision_changed');

    const departments = access.access.departments as Array<Record<string, unknown>>;
    const deptHits = departments.filter((d) => d.name === body.departmentName && departmentKeyOf(d) === body.departmentKey);
    if (deptHits.length !== 1) return error(409, 'department_changed');
    const dept = deptHits[0];
    const projects = Array.isArray(dept.projects) ? dept.projects as Array<Record<string, unknown>> : [];
    if (body.candidateVersion !== undefined) {
      const loaded = await loadWorkspace(admin, body.strategyId);
      if (!loaded.ok) return error(loaded.status, loaded.error);
      if (loaded.workspace.version !== body.candidateVersion) return error(409, 'version_conflict');
      const state = loaded.workspace.state;
      const draft = latestDraft(state);
      const candidates = draft?.newProjects.filter((c) => c.candidateId === body.projectId && c.departmentKey === body.departmentKey) ?? [];
      if (candidates.length !== 1) return error(409, 'project_changed');
      const candidate = candidates[0];
      if (String(candidate.project[body.field] ?? '').trim() !== body.before) return error(409, 'target_changed');
      if (body.before === body.after) return error(400, 'no_change');
      if (body.field === 'title') {
        const occupied = [...projects.map((p) => state.projectEdits.find((e) => e.projectId === stableIdText(p.id) && e.departmentKey === body.departmentKey)?.fields.title ?? String(p.title ?? '')),
          ...(draft?.newProjects.filter((c) => c.departmentKey === body.departmentKey && c.candidateId !== body.projectId).map((c) => String(c.project.title ?? '')) ?? [])];
        if (occupied.some((t) => titleKey(t) === titleKey(body.after))) return error(409, 'duplicate_title');
      }
      const updated = markAnalysisOutdatedIfPlanChanged(state, { ...editCandidateProject(state, body.projectId, { [body.field]: body.after }), status: 'draft', confirmed: null });
      const verified = verifyWorkspaceState(updated, departments);
      if (!verified.ok) return error(400, verified.error);
      const saved = await saveWorkspace(admin, { companyId: body.companyId, strategyId: body.strategyId, userId: access.access.userId, expectedVersion: body.candidateVersion, state: verified.state });
      if (!saved.ok) return error(saved.status, saved.error);
      await logAuditEvent({ companyId: body.companyId, actorUserId: access.access.userId, action: 'stage3_ai_candidate_work_draft_saved', targetType: 'strategy', targetId: body.strategyId, metadata: { candidateId: body.projectId, field: body.field, version: saved.version } });
      return NextResponse.json({ ok: true, version: saved.version, state: verified.state });
    }
    const hits = projects.filter((p) => stableIdText(p.id) === body.projectId);
    if (hits.length !== 1) return error(409, 'project_changed');
    const official = hits[0];
    const base = projectTextOf(official);
    const loaded = await loadWorkspace(admin, body.strategyId);
    if (!loaded.ok) return error(loaded.status, loaded.error);
    const state = loaded.workspace.state;
    const existing = state.projectEdits.find((e) => e.departmentKey === body.departmentKey && e.projectId === body.projectId);
    if (body.field === 'title') {
      const candidateTitles = state.drafts.flatMap((d) => d.newProjects)
        .filter((candidate) => candidate.departmentKey === body.departmentKey)
        .map((candidate) => String(candidate.project.title ?? ''));
      const occupied = projects.filter((p) => p !== official).map((p) => {
        const id = stableIdText(p.id);
        const edit = id ? state.projectEdits.find((e) => e.departmentKey === body.departmentKey && e.projectId === id) : undefined;
        return edit?.fields.title ?? String(p.title ?? '');
      });
      if ([...occupied, ...candidateTitles].some((name) => titleKey(name) === titleKey(body.after))) return error(409, 'duplicate_title');
    }
    const fields: ProjectTextFields = existing ? { ...existing.fields } : { ...base };
    const before = (fields[body.field] ?? '').trim();
    if (before !== body.before) return error(409, 'target_changed');
    if (before === body.after) return error(400, 'no_change');
    fields[body.field] = body.after;
    const projectEdits = state.projectEdits.filter((e) => !(e.departmentKey === body.departmentKey && e.projectId === body.projectId));
    const baseIsCurrent = Object.keys(base).every((key) => fields[key as keyof ProjectTextFields] === base[key as keyof ProjectTextFields]);
    if (!baseIsCurrent) projectEdits.push({ departmentKey: body.departmentKey, projectId: body.projectId, fields, base });
    const updated = markAnalysisOutdatedIfPlanChanged(state, { ...state, status: 'draft', confirmed: null, projectEdits });
    const verified = verifyWorkspaceState(updated, departments);
    if (!verified.ok) return error(400, verified.error);
    const saved = await saveWorkspace(admin, {
      companyId: body.companyId, strategyId: body.strategyId, userId: access.access.userId,
      expectedVersion: loaded.workspace.version, state: verified.state,
    });
    if (!saved.ok) return error(saved.status, saved.error);
    await logAuditEvent({
      companyId: body.companyId, actorUserId: access.access.userId,
      action: 'stage3_ai_project_work_draft_saved', targetType: 'strategy', targetId: body.strategyId,
      metadata: { departmentKey: body.departmentKey, projectId: body.projectId, field: body.field, version: saved.version },
    });
    return NextResponse.json({ ok: true, version: saved.version, state: verified.state });
  } catch {
    return error(500, 'internal_error');
  }
}
