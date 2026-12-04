export const REQUEST_STATUSES = ['pending', 'reviewing', 'scheduled', 'resolved', 'on_hold'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export type RequestBucket = 'unhandled' | 'in_progress' | 'done' | 'all';

const BUCKET_STATUSES: Record<RequestBucket, readonly RequestStatus[]> = {
  unhandled: ['pending'],
  in_progress: ['reviewing', 'scheduled', 'on_hold'],
  done: ['resolved'],
  all: REQUEST_STATUSES,
};

export function isRequestBucket(value: string): value is RequestBucket {
  return value in BUCKET_STATUSES;
}

export function statusesForBucket(bucket: RequestBucket): readonly RequestStatus[] {
  return BUCKET_STATUSES[bucket];
}

export function isRequestStatus(value: string): value is RequestStatus {
  return (REQUEST_STATUSES as readonly string[]).includes(value);
}

export const ADMIN_STATUS_LABELS: Record<RequestStatus, string> = {
  pending: '未対応',
  reviewing: '確認中',
  scheduled: 'すり合わせ設定済み',
  resolved: '対応完了',
  on_hold: '保留',
};

export function employeeStatusLabel(status: string): string {
  if (status === 'pending') return '受付済み';
  if (status === 'resolved') return '完了';
  return '対応中';
}

export function hasUnreadReply(
  latestAdminMessageAt: string | null,
  requesterReadAt: string | null,
): boolean {
  if (!latestAdminMessageAt) return false;
  if (!requesterReadAt) return true;
  return new Date(latestAdminMessageAt).getTime() > new Date(requesterReadAt).getTime();
}
