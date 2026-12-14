import 'server-only';
import { NextResponse } from 'next/server';
import { authorizeProjectMeetings } from '@/lib/stage5/projectMeetingAccess';
import { projectMeetingScope } from '@/lib/stage5/projectMeetings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const parsed = projectMeetingScope.safeParse(Object.fromEntries(params));
    const page = Number(params.get('page') ?? 0);
    if (!parsed.success || !Number.isInteger(page) || page < 0 || page > 99) {
      return NextResponse.json({ error: 'invalid_scope' }, { status: 400 });
    }
    const scope = parsed.data;
    const access = await authorizeProjectMeetings(req, scope);
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
    if (!access.canManage) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const pageSize = 25;
    const result = await access.admin.from('company_members').select('user_id')
      .eq('company_id', scope.companyId).order('user_id').range(page * pageSize, (page + 1) * pageSize);
    if (result.error) return NextResponse.json({ error: 'participants_lookup_failed' }, { status: 503 });
    const candidates = await Promise.all((result.data ?? []).slice(0, pageSize).map(async ({ user_id }) => {
      const { data, error } = await access.admin.auth.admin.getUserById(user_id);
      if (error || !data.user) return null;
      const name = data.user.user_metadata?.name ?? data.user.user_metadata?.full_name;
      return {
        id: user_id,
        name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : `氏名未登録（${user_id.slice(0, 8)}）`,
      };
    }));
    return NextResponse.json({ candidates: candidates.filter(Boolean), hasMore: (result.data?.length ?? 0) > pageSize }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return NextResponse.json({ error: 'participants_lookup_failed' }, { status: 503 });
  }
}
