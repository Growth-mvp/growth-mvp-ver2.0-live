import 'server-only';

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditEvent } from '@/lib/server/auditLog';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { parseStage2Candidate } from '@/lib/stage2/stage2Input';
import { isSavedStage2Op, planStage2Input, sameStage2Preview, type Stage2InputFields } from '@/lib/stage2/stage2InputChange';

export const runtime = 'nodejs';

const requestSchema = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  op: z.object({ kind: z.string() }).passthrough(),
  preview: z.object({
    target: z.string().max(512),
    before: z.string().max(8000),
    after: z.string().max(8301),
  }),
});

const columns = {
  strength: 'strength',
  weakness: 'weakness',
  opportunity: 'opportunity',
  threat: 'threat',
  swotSuggestions: 'swot_suggestions',
  companyTargets: 'company_targets',
  answers12: 'answers12',
} as const satisfies Record<keyof Stage2InputFields, string>;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, request);
    if (!userId) return fail('unauthorized', 401);

    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail('invalid_payload', 400);
    const { companyId, strategyId, revision, preview } = parsed.data;
    const membership = await requireMembership(admin, userId, companyId);
    if (membership?.companyId !== companyId || membership.role !== 'admin') return fail('forbidden', 403);

    const current = await admin.from('strategy_data')
      .select('revision, strength, weakness, opportunity, threat, swot_suggestions, company_targets, answers12')
      .eq('id', strategyId).eq('company_id', companyId).maybeSingle();
    if (current.error) return fail('read_failed', 503);
    const row = current.data;
    if (!row) return fail('forbidden', 403);
    if (row.revision !== revision) return fail('revision_changed', 409);

    const swot = {
      strength: row.strength ?? '', weakness: row.weakness ?? '',
      opportunity: row.opportunity ?? '', threat: row.threat ?? '',
    };
    const op = parseStage2Candidate(parsed.data.op, {
      targets: Array.isArray(row.company_targets) ? row.company_targets.filter((t) => t && typeof t === 'object') : [],
      swot, answers: {}, focusQuestionId: null, questionIds: STAGE2_QUESTIONS_12.map((q) => q.id),
    });
    if (!op || !isSavedStage2Op(op)) return fail('invalid_operation', 400);

    // JSONB の既存データを検証できない場合は、空配列などで置き換えない。
    const targets = row.company_targets;
    const answers = row.answers12;
    const suggestions = row.swot_suggestions;
    const safeArray = (value: unknown) => value == null || (Array.isArray(value) &&
      value.every((item) => item && typeof item === 'object' && !Array.isArray(item)));
    if ((op.kind.startsWith('target.') && (!safeArray(targets) || targets?.some((t: { label?: unknown }) => typeof t.label !== 'string'))) ||
        (op.kind === 'answer.set' && !safeArray(answers)) ||
        ('field' in op && (typeof swot[op.field] !== 'string' ||
          ((op.field === 'opportunity' || op.field === 'threat') && suggestions != null &&
            (typeof suggestions !== 'object' || Array.isArray(suggestions)))))) {
      return fail('unverifiable_data', 409);
    }

    const change = planStage2Input(op, {
      ...swot, companyTargets: targets ?? [], answers12: answers ?? [], swotSuggestions: suggestions ?? undefined,
    }, randomUUID());
    if (!change.ok || !sameStage2Preview(change.preview, preview)) return fail('target_changed', 409);

    // 更新対象は承認された項目の列に絞る。並行更新時は条件付き UPDATE を再試行しない。
    const keys = Object.keys(change.patch) as Array<keyof Stage2InputFields>;
    const dbPatch = Object.fromEntries(keys.map((key) => [columns[key], change.patch[key]]));
    const saved = await admin.from('strategy_data')
      .update({ ...dbPatch, revision: revision + 1, updated_by: userId })
      .eq('id', strategyId).eq('company_id', companyId).eq('revision', revision)
      .select('revision, strength, weakness, opportunity, threat, swot_suggestions, company_targets, answers12')
      .maybeSingle();
    if (saved.error) return fail('save_failed', 500);
    if (!saved.data) return fail('revision_changed', 409);
    const savedColumns = Object.fromEntries(keys.map((key) => [columns[key], saved.data![columns[key]]]));
    if (saved.data.revision !== revision + 1 || !isDeepStrictEqual(savedColumns, JSON.parse(JSON.stringify(dbPatch)))) {
      return fail('result_unverified', 503);
    }

    await logAuditEvent({ companyId, actorUserId: userId, action: 'AI_OPERATION_APPROVED',
      targetType: 'strategy', targetId: strategyId, metadata: { operation: 'stage2.input', kind: op.kind } });
    const patch = Object.fromEntries(keys.map((key) => [key, saved.data![columns[key]]]));
    return NextResponse.json({ revision: saved.data.revision, patch, flash: change.flash });
  } catch {
    return fail('result_unverified', 503);
  }
}
