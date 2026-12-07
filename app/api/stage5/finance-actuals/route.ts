import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { assertMinRole, getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { applyFinanceActualBatch, patchStrategyDepartments, type StrategyIo } from '@/lib/stage5/partialStrategyWrite';
import { FINANCE_ACTUAL_NOTE_MAX } from '@/lib/stage5/financeActuals';
import { buildStateFromDbRow } from '@/utils/supabase/strategy';

const schema = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  projectId: z.string().trim().min(1).max(200),
  changes: z.array(z.object({
    itemKey: z.string().trim().min(1).max(200),
    ym: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    amountYen: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    grossMarginPct: z.number().finite().min(0).max(100).nullish(),
    additionalSgaYen: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
    note: z.string().max(FINANCE_ACTUAL_NOTE_MAX).optional(),
    expectedBeforeKey: z.string().max(1000),
  })).min(1).max(200),
});

export async function POST(req: Request) {
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
    const { companyId, strategyId, projectId, changes } = parsed.data;
    const membership = await requireMembership(admin, userId, companyId);
    if (!membership || membership.companyId !== companyId) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    try {
      await assertMinRole(membership, 'manager');
    } catch {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    const io: StrategyIo = {
      async read(scope) {
        const { data, error } = await admin.from('strategy_data').select('*')
          .eq('id', strategyId).eq('company_id', scope).maybeSingle();
        return { row: data ? { ...data, snapshot: buildStateFromDbRow(data) as Record<string, unknown> } : null, error };
      },
      async write({ companyId: scope, rowId, expectedRevision, departments, actorId }) {
        const { data, error } = await admin.from('strategy_data')
          .update({ departments, updated_by: actorId, updated_at: new Date().toISOString() })
          .eq('id', rowId).eq('company_id', scope).eq('revision', expectedRevision)
          .select('*').maybeSingle();
        return { row: data ? { ...data, snapshot: buildStateFromDbRow(data) as Record<string, unknown> } : null, error };
      },
    };
    const nowIso = new Date().toISOString();
    const saved = await patchStrategyDepartments(io, {
      companyId, actorId: userId, rowId: strategyId,
      apply: (departments) => applyFinanceActualBatch(departments, { projectId, changes, nowIso, actorId: userId }),
    });
    if (saved.ok) return NextResponse.json(saved);
    const status = saved.reason === 'read_failed' || saved.reason === 'write_failed' ? 503
      : saved.reason === 'row_not_found' ? 403
        : saved.reason === 'invalid-value' ? 400 : 409;
    return NextResponse.json({ error: saved.reason }, { status });
  } catch {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
