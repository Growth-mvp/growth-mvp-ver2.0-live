// /app/api/invites/info/route.ts
import 'server-only';

export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { readInviteCookie, clearInviteCookieHeader } from '@/lib/server/inviteCookie';

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
};

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function GET(req: Request) {
  const admin = getSupabaseAdmin();

  try {
    // 1) トークンは HttpOnly Cookie から読む（URL には載せない）
    const token = readInviteCookie(req);

    if (!token) {
      return NextResponse.json(
        {
          error: 'token_required',
          message: 'Token is required',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const tokenHash = hashToken(token);

    // 2) Look up invite by token hash
    const { data: invite, error: lookupErr } = await admin
      .from('company_invites')
      .select('id, email, company_id, role, expires_at, accepted_at, created_by')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (lookupErr || !invite) {
      console.error('[invites/info] invite lookup failed:', { code: lookupErr?.code ?? null });
      return NextResponse.json(
        {
          error: 'invite_not_found',
          message: '招待が見つかりません',
        },
        { status: 404, headers: { ...NO_STORE_HEADERS, 'Set-Cookie': clearInviteCookieHeader() } }
      );
    }

    // 3) Check if already used
    if (invite.accepted_at) {
      console.warn('[invites/info] invite already used:', {
        inviteId: invite.id,
      });
      return NextResponse.json(
        {
          error: 'invite_already_used',
          message: 'この招待は既に使用されています',
        },
        { status: 400, headers: { ...NO_STORE_HEADERS, 'Set-Cookie': clearInviteCookieHeader() } }
      );
    }

    // 4) Check if expired
    const now = new Date();
    const expiresAt = new Date(invite.expires_at);
    if (now > expiresAt) {
      console.warn('[invites/info] invite expired:', {
        inviteId: invite.id,
        expiresAt: invite.expires_at,
      });
      return NextResponse.json(
        {
          error: 'invite_expired',
          message: '招待の有効期限が切れています',
        },
        { status: 400, headers: { ...NO_STORE_HEADERS, 'Set-Cookie': clearInviteCookieHeader() } }
      );
    }

    // 5) Get company name
    const { data: company, error: compErr } = await admin
      .from('companies')
      .select('id, name')
      .eq('id', invite.company_id)
      .maybeSingle();

    if (compErr || !company) {
      console.warn('[invites/info] company lookup failed:', { code: compErr?.code ?? null });
      // 継続可能：会社名なしで返す
    }

    console.log('[invites/info] Found valid invite');

    // 6) Return invite info
    return NextResponse.json(
      {
        ok: true,
        email: invite.email,
        companyId: invite.company_id,
        companyName: company?.name || '(会社情報取得失敗)',
        role: invite.role,
        expiresAt: invite.expires_at,
        inviteId: invite.id,
      },
      {
        status: 200,
        headers: NO_STORE_HEADERS,
      }
    );
  } catch (e: any) {
    console.error('[invites/info] failed:', e instanceof Error ? e.name : 'unknown');

    return NextResponse.json(
      {
        error: 'invite_lookup_failed',
        message: 'Invite lookup failed',
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
