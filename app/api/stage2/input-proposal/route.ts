import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { makeSnapshot, currentMonthInJapan } from '@/lib/autopilot/snapshot';
import { proposeMissingInputs } from '@/lib/autopilot/generate';
import { policyKeys } from '@/lib/autofill/management';

export const maxDuration = 60;
export async function POST(req: Request) {
  const scope = z
    .object({ companyId: z.string().uuid(), strategyId: z.string().uuid(), revision: z.number().int() })
    .safeParse(await req.json().catch(() => null));
  if (!scope.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  const { companyId, strategyId, revision } = scope.data;
  const admin = getSupabaseAdmin();
  const user = await getAuthUserIdFromBearer(admin, req);
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if ((await requireMembership(admin, user, companyId))?.role !== 'admin')
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { data } = await admin
    .from('strategy_data')
    .select(
      'id,company_id,revision,company_name,industry,business_content,customer_segment,business_segments,ceo_intent,thought,mission,vision,value,strength,weakness,company_targets,stage1_issues,finance_pl,finance_summary,csv_finance_data',
    )
    .eq('company_id', companyId)
    .eq('id', strategyId)
    .maybeSingle();
  if (!data || data.revision !== revision) return NextResponse.json({ error: 'source_changed' }, { status: 409 });
  const snapshot = makeSnapshot(data, currentMonthInJapan());
  if (!snapshot.ok) return NextResponse.json({ error: 'invalid_snapshot' }, { status: 422 });
  const fields = { ...data, ceoIntent: data.ceo_intent };
  const missing = policyKeys.filter((k) => !String(fields[k] ?? '').trim());
  try {
    const proposal = missing.length
      ? await proposeMissingInputs(
          snapshot.snapshot,
          {
            missing,
            thought: data.thought,
            segments: data.business_segments,
            strength: data.strength,
            weakness: data.weakness,
          },
          req.signal,
        )
      : {};
    return NextResponse.json({ proposal }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'generation_failed' }, { status: 502 });
  }
}
