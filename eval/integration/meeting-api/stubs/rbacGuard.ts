export async function getAuthUserIdFromBearer(_admin: unknown, req: Request): Promise<string | null> {
  const m = /^Bearer test:([0-9a-f-]{36})$/i.exec(req.headers.get('authorization') ?? '');
  return m ? m[1] : null;
}

export async function requireMembership(admin: any, userId: string, companyId?: string) {
  const rows = await admin.sql('select company_id, role from company_members where user_id = $1 and company_id = $2', [userId, companyId]);
  if (!rows[0]) return null;
  return { companyId: String(rows[0].company_id), role: String(rows[0].role), departmentId: null, userId };
}
