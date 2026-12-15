import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

type RpcError = { code?: string | null; message?: string | null };

export function mapRequestRpcError(error: RpcError): { status: number; error: string } {
  switch (error.code) {
    case '42501':
      return { status: 403, error: 'forbidden' };
    case 'P0002':
      if (error.message?.includes('case_not_found')) return { status: 404, error: 'case_not_found' };
      return { status: 404, error: 'request_not_found' };
    case '22023':
      if (error.message?.includes('assignee_not_admin')) return { status: 400, error: 'assignee_not_admin' };
      return { status: 400, error: 'invalid_input' };
    default:
      return { status: 500, error: 'failed_to_save' };
  }
}

export type MemberIdentity = { name: string | null; email: string | null };

type AuthUserLike = {
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
};

/** メンバー管理（app/api/admin/members）と同じ取得元：認証ユーザーの name、なければ full_name */
export function identityFromAuthUser(user: AuthUserLike): MemberIdentity {
  const meta = user.user_metadata ?? {};
  const raw = meta.name ?? meta.full_name;
  const name = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  return { name, email: user.email ?? null };
}

export async function loadMemberIdentities(
  admin: ReturnType<typeof getSupabaseAdmin>,
  userIds: string[],
): Promise<Map<string, MemberIdentity>> {
  const unique = [...new Set(userIds.filter(Boolean))];
  const entries = await Promise.all(
    unique.map(async (id): Promise<[string, MemberIdentity]> => {
      const { data, error } = await admin.auth.admin.getUserById(id);
      if (error || !data?.user) return [id, { name: null, email: null }];
      return [id, identityFromAuthUser(data.user as AuthUserLike)];
    }),
  );
  return new Map(entries);
}
