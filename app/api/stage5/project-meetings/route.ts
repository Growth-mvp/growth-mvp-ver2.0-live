import 'server-only';
import { NextResponse } from 'next/server';
import { authorizeProjectMeetings } from '@/lib/stage5/projectMeetingAccess';
import { projectMeetingScope, projectMeetingWrite } from '@/lib/stage5/projectMeetings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const table = 'stage5_project_meetings';
const historyPageSize = 20;
const viewFields = 'id,meeting_date,participants,participant_ids,minutes,version,status,updated_at';
const writeFields = viewFields + ',notes';
const json = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const parsed = projectMeetingScope.safeParse(Object.fromEntries(params));
    const historyPage = Number(params.get('historyPage') ?? 0);
    if (!parsed.success || !Number.isSafeInteger(historyPage) || historyPage < 0 || historyPage > 1000) {
      return json({ error: 'invalid_scope' }, 400);
    }
    const scope = parsed.data;
    const access = await authorizeProjectMeetings(req, scope);
    if (!access.ok) return json({ error: access.error }, access.status);
    const { admin, userId, canManage } = access;
    const scoped = () => admin.from(table);
    const publishedQuery = scoped().select(viewFields)
      .eq('company_id', scope.companyId).eq('strategy_id', scope.strategyId).eq('project_id', scope.projectId)
      .eq('department_id', scope.departmentId).eq('status', 'published');
    const published = await (canManage ? publishedQuery : publishedQuery.contains('participant_ids', [userId]))
      .order('meeting_date', { ascending: false }).order('updated_at', { ascending: false }).order('id')
      .range(historyPage * historyPageSize, (historyPage + 1) * historyPageSize);
    if (published.error) return json({ error: 'meeting_read_failed' }, 503);
    const drafts = canManage && historyPage === 0 ? await scoped().select(writeFields)
      .eq('company_id', scope.companyId).eq('strategy_id', scope.strategyId).eq('project_id', scope.projectId)
      .eq('department_id', scope.departmentId).eq('status', 'draft').eq('created_by', userId)
      .order('updated_at', { ascending: false }).limit(20) : { data: [], error: null };
    if (drafts.error) return json({ error: 'meeting_read_failed' }, 503);
    const publishedRows = published.data ?? [];
    return json({ published: publishedRows.slice(0, historyPageSize), hasMore: publishedRows.length > historyPageSize, drafts: drafts.data, canManage });
  } catch {
    return json({ error: 'meeting_read_failed' }, 503);
  }
}

export async function POST(req: Request) {
  try {
    const parsed = projectMeetingWrite.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json({ error: 'invalid_meeting' }, 400);
    const value = parsed.data;
    const access = await authorizeProjectMeetings(req, value);
    if (!access.ok) return json({ error: access.error }, access.status);
    if (!access.canManage) return json({ error: 'forbidden' }, 403);
    const { admin, userId } = access;
    if (value.status === 'published' && ![value.minutes.progress, value.minutes.decisions, value.minutes.nextActions].some(Boolean)) {
      return json({ error: 'minutes_required' }, 400);
    }
    const participantIds = [...new Set(value.participantIds)];
    if (participantIds.length) {
      const members = await admin.from('company_members').select('user_id')
        .eq('company_id', value.companyId).in('user_id', participantIds);
      if (members.error) return json({ error: 'participants_lookup_failed' }, 503);
      if (new Set((members.data ?? []).map((member) => member.user_id)).size !== participantIds.length) {
        return json({ error: 'invalid_participant' }, 400);
      }
    }
    const fields = {
      meeting_date: value.meetingDate,
      participants: value.participants,
      participant_ids: participantIds,
      notes: value.status === 'published' ? '' : value.notes,
      minutes: value.minutes,
      status: value.status,
      updated_at: new Date().toISOString(),
      version: value.expectedVersion + 1,
    };
    const scope = {
      id: value.meetingId, company_id: value.companyId, strategy_id: value.strategyId,
      department_id: value.departmentId, project_id: value.projectId, created_by: userId,
    };
    if (value.expectedVersion === 0) {
      const result = await admin.from(table).insert({ ...scope, ...fields })
        .select(writeFields).single();
      if (result.error?.code === '23505') return json({ error: 'meeting_changed' }, 409);
      if (result.error || !result.data) return json({ error: 'meeting_save_failed' }, 503);
      return json({ meeting: result.data }, 201);
    }
    const result = await admin.from(table).update(fields).match(scope)
      .eq('status', 'draft').eq('version', value.expectedVersion)
      .select(writeFields).maybeSingle();
    if (result.error) return json({ error: 'meeting_save_failed' }, 503);
    return result.data ? json({ meeting: result.data }) : json({ error: 'meeting_changed' }, 409);
  } catch {
    return json({ error: 'meeting_save_failed' }, 503);
  }
}
