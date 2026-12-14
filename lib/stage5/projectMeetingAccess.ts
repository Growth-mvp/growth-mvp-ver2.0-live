import 'server-only';

import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { findExecutionTarget } from '@/lib/ceoChat/executionScope';
import { canManageProjectMeeting, type ProjectMeetingScope } from './projectMeetings';

export const meetingStorageEnabled = () => process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS === 'true';

export async function authorizeProjectMeetings(req: Request, scope: ProjectMeetingScope) {
  if (!meetingStorageEnabled()) return { ok: false, status: 404, error: 'feature_disabled' } as const;
  const admin = getSupabaseAdmin();
  const userId = await getAuthUserIdFromBearer(admin, req);
  if (!userId) return { ok: false, status: 401, error: 'unauthorized' } as const;
  const membership = await requireMembership(admin, userId, scope.companyId);
  if (membership?.companyId !== scope.companyId) return { ok: false, status: 403, error: 'forbidden' } as const;
  const { data, error } = await admin.from('strategy_data').select('departments')
    .eq('company_id', scope.companyId).eq('id', scope.strategyId).maybeSingle();
  if (error) return { ok: false, status: 503, error: 'strategy_read_failed' } as const;
  const project = findExecutionTarget(data?.departments, scope);
  if (!project.ok) return { ok: false, status: 403, error: 'forbidden' } as const;
  const canManage = canManageProjectMeeting(userId, membership, scope.departmentId, project.project.ownerUserId);
  return { ok: true, admin, userId, canManage } as const;
}
