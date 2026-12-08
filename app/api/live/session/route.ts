import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthUserIdFromBearer, requireMembership, assertCompanyScopeByStrategyId } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const requestSchema = z.object({
  companyId: z.string().trim().min(1).max(100),
  strategyId: z.string().trim().min(1).max(100),
  sdp: z.string().min(1).max(100_000),
});

function featureEnabledFor(companyId: string): boolean {
  if (process.env.GPT_LIVE_ENABLED !== 'true') return false;
  const allowedCompanies = (process.env.GPT_LIVE_COMPANY_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  return allowedCompanies.includes(companyId);
}

export async function POST(request: Request) {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.GPT_LIVE_MODEL || 'gpt-live-1.1';
  if (!apiKey || !featureEnabledForCompanyFromConfig()) {
    return NextResponse.json({ error: 'voice_unavailable' }, { status: 503 });
  }

  const userId = await getAuthUserIdFromBearer(getSupabaseAdmin(), request);
  if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  const { companyId, strategyId, sdp } = parsed.data;
  if (!featureEnabledFor(companyId)) return NextResponse.json({ error: 'voice_unavailable' }, { status: 403 });

  const admin = getSupabaseAdmin();
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership || membership.companyId !== companyId) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    await assertCompanyScopeByStrategyId(admin, membership, strategyId);
  } catch {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  try {
    const response = await fetch('https://api.openai.com/v1/live/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session: {
          model,
          instructions: 'あなたはGROWTH SHIFTのAI経営コンサルタントです。経営判断や自社情報の確認が必要な相談は、既存の相談バックエンドに委譲してください。自社固有の数値や登録情報を推測で答えないでください。',
          delegation: { type: 'client' },
        },
        transport: { type: 'webrtc', sdp },
      }),
      cache: 'no-store',
    });
    if (!response.ok) {
      console.error('[live-session] upstream error', { status: response.status });
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    const result = await response.json() as { session?: { id?: string }; transport?: { sdp?: string } };
    if (typeof result.transport?.sdp !== 'string' || typeof result.session?.id !== 'string') {
      return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
    }
    return NextResponse.json({ sdp: result.transport.sdp, sessionId: result.session.id }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[live-session] request failed', error);
    return NextResponse.json({ error: 'live_connection_failed' }, { status: 502 });
  }
}

function featureEnabledForCompanyFromConfig(): boolean {
  return process.env.GPT_LIVE_ENABLED === 'true' && Boolean(process.env.GPT_LIVE_COMPANY_IDS?.trim());
}
