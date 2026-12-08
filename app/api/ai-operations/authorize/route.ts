import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { writeOperationsEnabled } from '@/lib/aiOperations/writeGate';
import { assertCompanyScopeByStrategyId, assertMinRole, getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';
import { authorizeKrActual } from '@/lib/stage5/krActualAuthorize';
import { authorizeFinanceActual } from '@/lib/stage5/financeActualAuthorize';
import { actionKeysFor, progressOf } from '@/lib/stage5/actionProgress';
import { loanFieldOf, stage6RawValue, type Stage6InputField } from '@/lib/aiOperations/stage6Input';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const ID_MAX = 100;
const STAGE6_FIELDS = ['targetRevenueYen', 'targetOperatingIncomeYen', 'targetYear', 'minCashYen', 'taxRate', 'depreciationYen', 'arRatio', 'inventoryRatio', 'apRatio', 'scenarioRevenueYen', 'scenarioOperatingIncomeYen'] as const satisfies readonly Stage6InputField[];

const bodySchema = z.object({
  companyId: z.string().trim().min(1).max(ID_MAX),
  strategyId: z.string().trim().min(1).max(ID_MAX),
  operation: z.enum(['stage2.ceoIntent', 'stage2.input', 'stage1.revenue', 'stage1.issue', 'stage1.input', 'stage3.question', 'stage3.mission', 'stage3.workField', 'stage3.keyIssueAdd', 'stage3.projectField', 'stage4.plan', 'stage4.adopt', 'stage5.kr', 'stage5.financeActual', 'stage5.progressComment', 'stage6.input']),
  expectedRevision: z.number().int().min(0).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  projectId: z.string().trim().min(1).max(ID_MAX).optional(),
  asOf: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  itemKey: z.string().trim().min(1).max(200).optional(),
  expectedBeforeKey: z.string().max(1000).optional(),
  additionalCostBeforeKey: z.string().max(1000).optional(),
  actionKey: z.string().min(1).max(300).optional(),
  expectedBeforeComment: z.string().max(500).optional(),
  stage6Field: z.string().refine((v) => (STAGE6_FIELDS as readonly string[]).includes(v) || loanFieldOf(v) !== null).transform((v) => v as Stage6InputField).optional(),
  expectedBeforeValue: z.number().finite().nullable().optional(),
});

const REQUIRED_ROLE = {
  'stage2.ceoIntent': 'admin',
  'stage1.revenue': 'manager',
  'stage1.issue': 'manager',
  'stage1.input': 'manager',
  'stage2.input': 'admin',
  'stage3.question': 'manager',
  'stage3.mission': 'manager',
  'stage3.workField': 'manager',
  'stage3.keyIssueAdd': 'manager',
  'stage3.projectField': 'manager',
  'stage4.plan': 'manager',
  'stage4.adopt': 'manager',
  // 一般社員は、担当の施策に限って登録できる（条件は下の確認で見る）
  'stage5.kr': 'member',
  'stage5.financeActual': 'manager',
  // 一般社員は、担当の施策の進捗メモに限って登録できる（担当の確認は下で行う）
  'stage5.progressComment': 'member',
  'stage6.input': 'manager',
} as const;

/** 利用者が承認した入力案を保存する前に、認証・会社所属・権限・戦略の所属を再検証する。保存はしない */
export async function POST(req: Request) {
  if (!writeOperationsEnabled()) return NextResponse.json({ error: 'write_operations_disabled' }, { status: 403 });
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
    if ((body.operation === 'stage3.mission' || body.operation === 'stage3.workField' || body.operation === 'stage3.keyIssueAdd' || body.operation === 'stage3.projectField') && body.expectedRevision === undefined) {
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
        ...(body.additionalCostBeforeKey !== undefined ? { additionalCostBeforeKey: body.additionalCostBeforeKey } : {}),
      });
      if (!check.ok) return NextResponse.json({ error: 'forbidden', reason: check.reason }, { status: 403 });
    }

    if (body.operation === 'stage5.progressComment') {
      if (!body.projectId || !body.actionKey || body.expectedBeforeComment === undefined) {
        return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
      }
      const { data: strategy } = await admin.from('strategy_data').select('departments')
        .eq('id', body.strategyId).eq('company_id', body.companyId).maybeSingle();
      if (!strategy) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      const departments = Array.isArray((strategy as { departments?: unknown }).departments)
        ? (strategy as { departments: unknown[] }).departments : [];
      const projectHits = departments.flatMap((d) => {
        const projects = (d as { projects?: unknown[] } | null)?.projects;
        return Array.isArray(projects) ? projects : [];
      }).filter((p) => String((p as { id?: unknown } | null)?.id ?? '') === body.projectId);
      if (projectHits.length !== 1) return NextResponse.json({ error: 'project_missing' }, { status: 403 });
      const isManagerRole = membership.role === 'admin' || membership.role === 'manager';
      if (!isManagerRole && String((projectHits[0] as { ownerUserId?: unknown }).ownerUserId ?? '') !== userId) {
        return NextResponse.json({ error: 'forbidden', reason: 'not_owner' }, { status: 403 });
      }
      const planResult = await admin.from('stage4_plan_documents').select('status, start_info, ai_draft')
        .eq('company_id', body.companyId).eq('strategy_id', body.strategyId).eq('project_id', body.projectId).maybeSingle();
      const plan = planResult.data as { status?: unknown; start_info?: { at?: unknown } | null; ai_draft?: unknown } | null;
      if (planResult.error || !plan || plan.status !== 'DRAFT' || !plan.start_info || typeof plan.start_info.at !== 'string') {
        return NextResponse.json({ error: 'plan_unavailable' }, { status: 403 });
      }
      const allowed = actionKeysFor(plan.start_info.at, plan.ai_draft).map((x) => x.key);
      if (!allowed.includes(body.actionKey)) return NextResponse.json({ error: 'action_missing' }, { status: 403 });
      const existing = progressOf(projectHits[0])[body.actionKey]?.result ?? '';
      if (existing !== body.expectedBeforeComment) return NextResponse.json({ error: 'progress_changed' }, { status: 409 });
    }

    if (body.operation === 'stage6.input') {
      if (!body.stage6Field || body.expectedBeforeValue === undefined) {
        return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
      }
      if ((body.stage6Field === 'scenarioRevenueYen' || body.stage6Field === 'scenarioOperatingIncomeYen') !== (body.year !== undefined)) {
        return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
      }
    }

    const { data: row } = await admin
      .from('strategy_data')
      .select('*')
      .eq('id', body.strategyId)
      .eq('company_id', body.companyId)
      .maybeSingle();
    if (typeof row?.revision !== 'number') {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    if ((body.operation === 'stage3.mission' || body.operation === 'stage3.workField' || body.operation === 'stage3.keyIssueAdd' || body.operation === 'stage3.projectField') && row.revision !== body.expectedRevision) {
      return NextResponse.json({ error: 'revision_changed' }, { status: 409 });
    }
    if (body.operation === 'stage6.input') {
      const beforeValue = stage6RawValue(row.csv_finance_data, body.stage6Field!, body.companyId, body.year);
      if (beforeValue !== body.expectedBeforeValue) return NextResponse.json({ error: 'condition_changed' }, { status: 409 });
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
        ...(body.stage6Field ? { stage6Field: body.stage6Field, expectedBeforeValue: body.expectedBeforeValue } : {}),
      },
    });

    return NextResponse.json({ ok: true, revision: row.revision });
  } catch {
    return NextResponse.json({ error: 'server_error' }, { status: 500 });
  }
}
