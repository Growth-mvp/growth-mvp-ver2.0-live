// AI経営コンサルタントの進行判定に使う、STAGE3・4の保存済みの状態を返す（読み取りのみ・AIは呼ばない）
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
import { stage3StatusOf, stage4StatusOf } from '@/lib/companion/companionProgressFacts';

const QuerySchema = z.object({ companyId: z.string().uuid(), strategyId: z.string().uuid() });

export async function GET(req: Request) {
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

    const [workspace, plans] = await Promise.all([
      loadWorkspace(admin, parsed.data.strategyId),
      loadStage4PlanRows(admin, parsed.data.companyId, parsed.data.strategyId),
    ]);
    return NextResponse.json({
      stage3: workspace.ok ? stage3StatusOf(workspace.workspace) : 'unknown',
      stage4: plans ? stage4StatusOf(plans) : 'unknown',
    });
  } catch {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
