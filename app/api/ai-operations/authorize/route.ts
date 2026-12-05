import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { assertCompanyScopeByStrategyId, assertMinRole, getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';
import { authorizeKrActual } from '@/lib/stage5/krActualAuthorize';
import { authorizeFinanceActual } from '@/lib/stage5/financeActualAuthorize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const ID_MAX = 100;

const bodySchema = z.object({
  companyId: z.string().trim().min(1).max(ID_MAX),
  strategyId: z.string().trim().min(1).max(ID_MAX),
  operation: z.enum(['stage2.ceoIntent', 'stage2.input', 'stage1.revenue', 'stage1.issue', 'stage1.input', 'stage3.question', 'stage3.mission', 'stage4.plan', 'stage4.adopt', 'stage5.kr', 'stage5.financeActual', 'stage6.input']),
  expectedRevision: z.number().int().min(0).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  projectId: z.string().trim().min(1).max(ID_MAX).optional(),
  asOf: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  itemKey: z.string().trim().min(1).max(200).optional(),
  expectedBeforeKey: z.string().max(1000).optional(),
});

const REQUIRED_ROLE = {
  'stage2.ceoIntent': 'admin',
  'stage1.revenue': 'manager',
  'stage1.issue': 'manager',
  'stage1.input': 'manager',
  'stage2.input': 'admin',
  'stage3.question': 'manager',
  'stage3.mission': 'manager',
  'stage4.plan': 'manager',
  'stage4.adopt': 'manager',
  // 一般社員は、担当の施策に限って登録できる（条件は下の確認で見る）
  'stage5.kr': 'member',
  'stage5.financeActual': 'manager',
  'stage6.input': 'manager',
} as const;

/** 利用者が承認した入力案を保存する前に、認証・会社所属・権限・戦略の所属を再検証する。保存はしない */
export async function POST(req: Request) {
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
    }
    const body = parsed.data;
    if (body.operation === 'stage3.mission' && body.expectedRevision === undefined) {
      return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
    }

    const membership = await requireMembership(admin, userId, body.companyId);
    if (!membership || membership.companyId !== body.companyId) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    try {
      await assertMinRole(membership, REQUIRED_ROLE[body.operation]);
      await assertCompanyScopeByStrategyId(admin, membership, body.strategyId);
    } catch {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    if (body.operation === 'stage5.kr') {
      if (!body.projectId || !body.asOf) {
        return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
      }
      const check = await authorizeKrActual(admin, {
        userId,
        role: membership.role ?? null,
        companyId: body.companyId,
        strategyId: body.strategyId,
        projectId: body.projectId,
        asOfYm: body.asOf,
      });
      if (!check.ok) {
        return NextResponse.json({ error: 'forbidden', reason: check.reason }, { status: 403 });
      }
    }

    if (body.operation === 'stage5.financeActual') {
      if (!body.projectId || !body.asOf || !body.itemKey || body.expectedBeforeKey === undefined) {
        return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
      }
      const check = await authorizeFinanceActual(admin, {
        companyId: body.companyId,
        strategyId: body.strategyId,
        projectId: body.projectId,
        itemKey: body.itemKey,
        ym: body.asOf,
        expectedBeforeKey: body.expectedBeforeKey,
      });
      if (!check.ok) return NextResponse.json({ error: 'forbidden', reason: check.reason }, { status: 403 });
    }

    const { data: row } = await admin
      .from('strategy_data')
      .select('revision')
      .eq('id', body.strategyId)
      .eq('company_id', body.companyId)
      .maybeSingle();
    if (typeof row?.revision !== 'number') {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    if (body.operation === 'stage3.mission' && row.revision !== body.expectedRevision) {
      return NextResponse.json({ error: 'revision_changed' }, { status: 409 });
    }

    await logAuditEvent({
      companyId: body.companyId,
      actorUserId: userId,
      action: 'AI_OPERATION_APPROVED',
      targetType: 'strategy',
      targetId: body.strategyId,
      metadata: {
        operation: body.operation,
        ...(body.expectedRevision !== undefined ? { expectedRevision: body.expectedRevision } : {}),
        ...(body.year !== undefined ? { year: body.year } : {}),
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.asOf ? { asOf: body.asOf } : {}),
        ...(body.itemKey ? { itemKey: body.itemKey } : {}),
      },
    });

    return NextResponse.json({ ok: true, revision: row.revision });
  } catch {
    return NextResponse.json({ error: 'server_error' }, { status: 500 });
  }
}
