export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { logAuditEvent } from '@/lib/server/auditLog';
import { PersonalProfileInputSchema } from '@/lib/personalProfile/profile';
import {
  deleteAllPersonalProfiles,
  deletePersonalProfile,
  getPersonalProfile,
  upsertPersonalProfile,
} from '@/lib/personalProfile/server';

const isCompanyId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100;

async function authorize(req: Request, companyId: unknown) {
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (!isCompanyId(companyId)) {
    return { error: NextResponse.json({ error: 'invalid payload' }, { status: 400 }) };
  }
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership) return { error: NextResponse.json({ error: 'no membership' }, { status: 403 }) };
  return { admin, userId, companyId };
}

export async function GET(req: Request) {
  const companyId = new URL(req.url).searchParams.get('companyId');
  const ctx = await authorize(req, companyId);
  if ('error' in ctx) return ctx.error;
  const profile = await getPersonalProfile(ctx.admin, ctx.userId, ctx.companyId);
  return NextResponse.json({ profile });
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'invalid payload' }, { status: 400 });
  const { companyId, ...fields } = body;
  const ctx = await authorize(req, companyId);
  if ('error' in ctx) return ctx.error;

  const parsed = PersonalProfileInputSchema.safeParse(fields);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid payload' }, { status: 400 });
  }

  await upsertPersonalProfile(ctx.admin, ctx.userId, ctx.companyId, parsed.data);
  await logAuditEvent({
    companyId: ctx.companyId,
    actorUserId: ctx.userId,
    action: 'PERSONAL_PROFILE_UPSERT',
    targetType: 'user_company_profile',
    targetId: ctx.userId,
  });
  return NextResponse.json({ ok: true, profile: parsed.data });
}

export async function DELETE(req: Request) {
  const params = new URL(req.url).searchParams;
  if (params.get('scope') === 'all') {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const deleted = await deleteAllPersonalProfiles(admin, userId);
    await logAuditEvent({
      actorUserId: userId,
      action: 'PERSONAL_PROFILE_DELETE_ALL',
      targetType: 'user_company_profile',
      targetId: userId,
      metadata: { deleted },
    });
    return NextResponse.json({ ok: true, deleted });
  }

  const ctx = await authorize(req, params.get('companyId'));
  if ('error' in ctx) return ctx.error;

  await deletePersonalProfile(ctx.admin, ctx.userId, ctx.companyId);
  await logAuditEvent({
    companyId: ctx.companyId,
    actorUserId: ctx.userId,
    action: 'PERSONAL_PROFILE_DELETE',
    targetType: 'user_company_profile',
    targetId: ctx.userId,
  });
  return NextResponse.json({ ok: true });
}
