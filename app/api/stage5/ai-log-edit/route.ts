import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { loadStrategyAccess } from '@/lib/server/stage3Adjustment';
import { logAuditEvent } from '@/lib/server/auditLog';
export const runtime = 'nodejs';
const Body = z.object({ companyId: z.string().uuid(), strategyId: z.string().uuid(), logId: z.string().uuid(), text: z.string().trim().min(1).max(4000), before: z.string().max(20000).optional() });
const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });
async function handle(req: Request, save: boolean) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(400, 'invalid_request');
    const b = parsed.data;
    const db = getSupabaseAdmin();
    const access = await loadStrategyAccess(db, req, b);
    if (!access.ok) return fail(access.status, access.error);
    const { data: row, error } = await db.from('progress_logs').select('id,company_id,user_id,okr_id,content').eq('id', b.logId).eq('company_id', b.companyId).maybeSingle();
    if (error) return fail(500, 'read_failed');
    if (!row || row.user_id !== access.access.userId) return fail(403, 'not_owner');
    const { data: okr, error: okrError } = await db.from('okrs').select('id').eq('id', row.okr_id).eq('company_id', b.companyId).eq('strategy_id', b.strategyId).maybeSingle();
    if (okrError) return fail(500, 'scope_read_failed');
    if (!okr) return fail(403, 'wrong_strategy');
    const content = String(row.content ?? '');
    const prefix = content.match(/^__META__[^\n]*(?:\r?\n|$)/)?.[0] ?? '';
    const body = content.slice(prefix.length).trim();
    const feedback = /^\[FB\]/.test(body);
    // Metadata and feedback kind are server-owned; user text cannot introduce a new record kind.
    if (/__META__|\[FB\]/.test(b.text)) return fail(400, 'reserved_marker');
    const after = `${prefix}${feedback ? '[FB]\n' : ''}${b.text}`;
    if (!save) return NextResponse.json({ ok: true, before: content, beforeText: body.replace(/^\[FB\]\s*/, ''), afterText: b.text, feedback });
    if (b.before === undefined || b.before !== content) return fail(409, 'target_changed');
    // A feedback write runs as its author so the same tenant and owner policies
    // apply here and to edits made directly in STAGE5.
    const writer = feedback ? createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { global: { headers: { Authorization: req.headers.get('authorization') ?? '' } }, auth: { persistSession: false, autoRefreshToken: false } },
    ) : db;
    const { data: saved, error: saveError } = await writer.from('progress_logs').update({ content: after }).eq('id', b.logId).eq('company_id', b.companyId).eq('user_id', access.access.userId).eq('okr_id', row.okr_id).eq('content', content).select('id,content').maybeSingle();
    if (saveError) return saveError.code === '42501' ? fail(403, 'forbidden') : fail(500, 'save_failed');
    if (!saved || saved.content !== after) return fail(409, 'target_changed');
    await logAuditEvent({ companyId: b.companyId, actorUserId: access.access.userId, action: 'stage5_ai_log_edited', targetType: 'progress_log', targetId: b.logId, metadata: { feedback } });
    return NextResponse.json({ ok: true });
  } catch { return fail(500, 'internal_error'); }
}
export const POST = (req: Request) => handle(req, false);
export const PATCH = (req: Request) => handle(req, true);
