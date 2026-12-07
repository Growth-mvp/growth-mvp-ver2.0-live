// /app/api/invites/accept/route.ts
import 'server-only';

export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import type { Role } from '@/lib/rbac';
import { logAuditEvent, extractAuditMetadata } from '@/lib/server/auditLog';

type Body = {
  token: string; // 平文のトークン
};

/**
 * トークンをSHA-256でハッシュ化（DB検索用）
 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * メール正規化（比較用）
 */
function normalizeEmail(e: string): string {
  return e.replace(/\u3000/g, ' ').trim().toLowerCase();
}

function clampRole(r: any): Role {
  return r === 'admin' || r === 'manager' ? r : 'member';
}

export async function POST(req: Request) {
  try {
    const admin = getSupabaseAdmin();

    // 1) 認証チェック（ログイン必須 / Bearer）
    // ★ requireMembership は呼ばない（招待受諾前なので所属不要）
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      console.error('[invites/accept] unauthorized - no bearer token');
      return NextResponse.json(
        {
          error: 'unauthorized',
          message: 'Bearer token is required and must be valid',
          detail: 'No valid authentication found in Authorization header',
        },
        { status: 401 }
      );
    }

    // 2) リクエストボディをパース
    let body: Body;
    try {
      body = (await req.json()) as Body;
    } catch (e: any) {
      console.error('[invites/accept] invalid json:', e?.message);
      return NextResponse.json(
        {
          error: 'invalid_json',
          message: 'Request body must be valid JSON',
          detail: e?.message || 'JSON parse failed',
        },
        { status: 400 }
      );
    }

    const token = body.token?.trim() || '';
    if (!token) {
      console.error('[invites/accept] token missing:', { userId });
      return NextResponse.json(
        {
          error: 'token_required',
          message: 'Invitation token is required',
          detail: 'Field "token" must be a non-empty string',
        },
        { status: 400 }
      );
    }

    // ざっくり防衛（hex 64文字=32byte想定。違っても弾きたい）
    if (!/^[0-9a-f]{32,256}$/i.test(token)) {
      console.error('[invites/accept] token invalid format:', {
        userId,
      });
      return NextResponse.json(
        {
          error: 'token_invalid_format',
          message: 'Invitation token format is invalid',
          detail: 'Token must be a hex string (32-256 characters)',
        },
        { status: 400 }
      );
    }

    // 3) トークンをハッシュ化して招待を検索
    const tokenHash = hashToken(token);

    const { data: invite, error: findErr } = await admin
      .from('company_invites')
      .select('id, company_id, email, role, expires_at, accepted_at, accepted_by')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (findErr) {
      console.error('[invites/accept] find failed:', {
        userId,
        error: findErr.message,
        code: findErr.code,
      });
      return NextResponse.json(
        {
          error: 'invite_lookup_failed',
          message: 'Failed to look up invitation',
          detail: findErr.message,
        },
        { status: 500 }
      );
    }

    // 4) 招待が見つからない
    if (!invite) {
      console.error('[invites/accept] invite not found:', {
        userId,
      });
      return NextResponse.json(
        {
          error: 'invite_not_found',
          message: 'Invitation not found',
          detail: 'The invitation token is invalid, expired, or already used',
        },
        { status: 404 }
      );
    }

    // 5) 期限チェック
    if (!invite.accepted_at && new Date(invite.expires_at) < new Date()) {
      console.error('[invites/accept] invite expired:', {
        userId,
        expiresAt: invite.expires_at,
      });
      return NextResponse.json(
        {
          error: 'invite_expired',
          message: 'Invitation has expired',
          detail: `This invitation expired on ${new Date(invite.expires_at).toISOString()}`,
        },
        { status: 410 }
      );
    }

    // 6) 使用済みチェック
    if (invite.accepted_at && invite.accepted_by !== userId) {
      console.warn('[invites/accept] invite already used:', {
        userId,
        acceptedAt: invite.accepted_at,
        acceptedBy: invite.accepted_by,
      });
      return NextResponse.json(
        {
          error: 'invite_already_used',
          message: 'Invitation has already been accepted',
          detail: `This invitation was accepted on ${new Date(invite.accepted_at).toISOString()}`,
        },
        { status: 410 }
      );
    }

    // 7) メール一致チェック（乗っ取り防止）
    const { data: authUser, error: authErr } = await admin.auth.admin.getUserById(userId);
    if (authErr || !authUser?.user) {
      console.error('[invites/accept] auth user lookup failed:', {
        userId,
        error: authErr?.message,
      });
      return NextResponse.json(
        {
          error: 'user_lookup_failed',
          message: 'Failed to verify your account',
          detail: authErr?.message || 'Could not retrieve user information',
        },
        { status: 500 }
      );
    }

    if (!authUser.user.email_confirmed_at) {
      return NextResponse.json({ error: 'email_not_confirmed' }, { status: 403 });
    }

    const userEmail = normalizeEmail(authUser.user.email || '');
    const inviteEmail = normalizeEmail(invite.email || '');

    if (!userEmail || userEmail !== inviteEmail) {
      console.error('[invites/accept] email mismatch:', {
        userId,
        userEmail: userEmail || '(no email)',
        inviteEmail,
      });
      return NextResponse.json(
        {
          error: 'email_mismatch',
          message: 'Email address mismatch',
          detail: `This invitation is for ${inviteEmail}, but you are logged in as ${userEmail || '(no email)'}`,
        },
        { status: 403 }
      );
    }

    // ★ 既存ユーザーか新規ユーザーかを判定
    // 主判定：
    // 1. identities に email_password パターンがあるか → パスワード設定済み
    // 2. user_metadata に password_set_at フラグがあるか → パスワード設定済みの指標
    // 補助情報：
    // - created_at が1時間以内 → 招待メール経由で新規作成の可能性あり（ログ用）

    // identities をチェック（パスワード設定済みの確認）
    const emailIdentities = (authUser.user.identities || []).filter(
      (id) => id.provider === 'email'
    );
    const hasEmailPasswordIdentity = emailIdentities.some(
      (id) => id.identity_data?.['sign_in_method'] === 'password'
    );

    // user_metadata に独自フラグがあるか確認
    const hasPasswordInMetadata = !!authUser.user.user_metadata?.['password_set_at'];

    // ★ 主判定：email_password identity または password_set_at がある → パスワード設定済み
    const hasPassword = hasEmailPasswordIdentity || hasPasswordInMetadata;
    const needsPasswordSetup = !hasPassword;

    // 補助情報：created_at の1時間以内判定（ログ用）
    const userCreatedTime = new Date(authUser.user.created_at).getTime();
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    const isRecentlyCreated = userCreatedTime > oneHourAgo;

    console.log('[invites/accept] password status check:', {
      userId,
      hasPassword,
      hasEmailPasswordIdentity,
      hasPasswordInMetadata,
      needsPasswordSetup,
      createdAt: authUser.user.created_at,
      isRecentlyCreated,
      identitiesCount: (authUser.user.identities || []).length,
    });

    // Membership creation and invite consumption must commit together.
    const { data: acceptedData, error: acceptErr } = await admin.rpc('accept_company_invite', {
      p_invite_id: invite.id,
      p_user_id: userId,
      p_email: userEmail,
    });
    const accepted = Array.isArray(acceptedData) ? acceptedData[0] : acceptedData;
    if (acceptErr || !accepted?.company_id || !accepted?.role) {
      const message = String(acceptErr?.message ?? 'invite_accept_failed');
      const status = message.includes('email_mismatch') ? 403
        : message.includes('email_not_confirmed') ? 403
        : message.includes('invite_expired') ? 410
        : message.includes('invite_already_used') ? 410
        : message.includes('invite_not_found') ? 404
        : 500;
      console.error('[invites/accept] atomic acceptance failed', { code: acceptErr?.code, status });
      return NextResponse.json({ error: status === 500 ? 'invite_accept_failed' : message.split(':')[0] }, { status });
    }
    const finalRole = clampRole(accepted.role);

    // 11) Audit logging
    const { ip, userAgent } = extractAuditMetadata(req);
    await logAuditEvent({
      companyId: invite.company_id,
      actorUserId: userId,
      action: 'invite_accepted',
      targetType: 'invite',
      targetId: invite.email,
      after: { email: userEmail, role: finalRole },
      ip,
      userAgent,
    });

    // 12) 成功
    return NextResponse.json({
      ok: true,
      companyId: invite.company_id,
      role: finalRole,
      email: userEmail,
      needsPasswordSetup,
    });
  } catch (e: any) {
    console.error('[invites/accept] failed:', e?.message || e);
    return NextResponse.json(
      { error: 'invite_acceptance_failed', detail: e?.message || 'unknown error' },
      { status: 500 }
    );
  }
}
