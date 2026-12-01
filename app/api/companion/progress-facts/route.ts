// AI経営コンサルタントの進行判定に使う、STAGE2〜4の保存済みの状態を返す（読み取りのみ・AIは呼ばない）
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { loadWorkspace } from '@/lib/server/stage3StrategyBook';
import { loadStage4PlanRows } from '@/lib/ceoChat/stage4PlanBlock';
import { isCompanionKilled, canLeadCompanyConsulting } from '@/lib/companion/companionPolicy';
import { loadRiskInputs } from '@/lib/companion/companionRiskLoader';
import {
  activeProjectIdsOf,
  planProgressOf,
  stage3StatusOf,
} from '@/lib/companion/companionProgressFacts';

const QuerySchema = z.object({ companyId: z.string().uuid(), strategyId: z.string().uuid() });

export async function GET(req: Request) {
  if (isCompanionKilled(process.env.NEXT_PUBLIC_CEO_COMPANION_DISABLED)) {
    return NextResponse.json({ error: 'companion_disabled' }, { status: 503 });
  }
  try {
    const url = new URL(req.url);
    const parsed = QuerySchema.safeParse({
      companyId: url.searchParams.get('companyId'),
      strategyId: url.searchParams.get('strategyId'),
    });
    if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });

    const admin = getSupabaseAdmin();
    const access = await loadStrategyAccess(admin, req, parsed.data);
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
    if (!canLeadCompanyConsulting(access.access.role)) {
      return NextResponse.json({ error: 'companion_scope_forbidden' }, { status: 403 });
    }

    const { companyId, strategyId } = parsed.data;
    const [workspace, rows, risk] = await Promise.all([
      loadWorkspace(admin, strategyId),
      loadStage4PlanRows(admin, companyId, strategyId),
      loadRiskInputs(admin, companyId, strategyId, new Date()),
    ]);
    const stage2 = access.access.stage2;
    return NextResponse.json({
      stage2: stage2.status,
      stage2Pending: stage2.status === 'confirmed' && stage2.pendingChanges,
      stage3: workspace.ok ? stage3StatusOf(workspace.workspace) : 'unknown',
      plans: rows ? planProgressOf(activeProjectIdsOf(access.access.departments), rows) : null,
      execution: risk.ok ? risk.inputs.execution : null,
    });
  } catch {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
