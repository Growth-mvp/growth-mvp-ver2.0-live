import { GET, POST } from './route';
import { authorizeProjectMeetings } from '@/lib/stage5/projectMeetingAccess';
import { emptyMeetingMinutes } from '@/lib/stage5/projectMeetings';

jest.mock('@/lib/stage5/projectMeetingAccess', () => ({ authorizeProjectMeetings: jest.fn() }));

const authorized = jest.mocked(authorizeProjectMeetings);
const scope = {
  companyId: '00000000-0000-4000-8000-000000000001',
  strategyId: '00000000-0000-4000-8000-000000000002',
  projectId: 'project-1',
  departmentId: 'department-1',
};
const base = {
  ...scope,
  meetingId: '00000000-0000-4000-8000-000000000003',
  expectedVersion: 0,
  meetingDate: '2026-12-14',
  participants: '',
  participantIds: [],
  notes: '会議にだけ残すメモ',
  minutes: { ...emptyMeetingMinutes, decisions: '決まった事項' },
  status: 'draft',
};

const setup = (canManage: boolean) => {
  const q = {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), contains: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(), in: jest.fn().mockResolvedValue({ data: [], error: null }),
    limit: jest.fn().mockResolvedValue({ data: [], error: null }), range: jest.fn().mockResolvedValue({ data: [], error: null }),
    insert: jest.fn().mockReturnThis(), update: jest.fn().mockReturnThis(), match: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue({ data: { id: base.meetingId }, error: null }),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  const admin = { from: jest.fn(() => q) };
  authorized.mockResolvedValue({ ok: true, userId: 'u1', canManage, admin } as unknown as Awaited<ReturnType<typeof authorizeProjectMeetings>>);
  return q;
};
const write = (data: Record<string, unknown>) => POST(new Request('http://local/api/stage5/project-meetings', {
  method: 'POST', body: JSON.stringify(data),
}));

it('参加者として閲覧するときは確定版だけを対象にし、メモを取得しない', async () => {
  const q = setup(false);
  const response = await GET(new Request('http://local/api/stage5/project-meetings?' + new URLSearchParams(scope)));
  expect(response.status).toBe(200);
  expect(q.eq).toHaveBeenCalledWith('company_id', scope.companyId);
  expect(q.eq).toHaveBeenCalledWith('status', 'published');
  expect(q.contains).toHaveBeenCalledWith('participant_ids', ['u1']);
  expect(q.select).toHaveBeenCalledTimes(1);
  expect(q.select.mock.calls[0][0]).not.toContain('notes');
});

it('作成権限がない利用者は保存できない', async () => {
  const q = setup(false);
  expect((await write(base)).status).toBe(403);
  expect(q.insert).not.toHaveBeenCalled();
});

it('確定時に元メモを公開データへ入れず、同じIDの再送で重複を作らない', async () => {
  const q = setup(true);
  expect((await write({ ...base, status: 'published' })).status).toBe(201);
  expect(q.insert).toHaveBeenCalledWith(expect.objectContaining({ id: base.meetingId, status: 'published', notes: '' }));
  q.single.mockResolvedValueOnce({ data: null, error: { code: '23505' } });
  expect((await write({ ...base, status: 'published' })).status).toBe(409);
});

it('下書きの更新を主体・施策・状態・版で制限する', async () => {
  const q = setup(true);
  expect((await write({ ...base, expectedVersion: 3 })).status).toBe(409);
  expect(q.match).toHaveBeenCalledWith(expect.objectContaining({ id: base.meetingId, created_by: 'u1', project_id: scope.projectId }));
  expect(q.eq).toHaveBeenCalledWith('status', 'draft');
  expect(q.eq).toHaveBeenCalledWith('version', 3);
});

it('他社の利用者を共有先として指定しても保存できない', async () => {
  const q = setup(true);
  const participantIds = ['00000000-0000-4000-8000-000000000004'];
  expect((await write({ ...base, participantIds })).status).toBe(400);
  expect(q.in).toHaveBeenCalledWith('user_id', participantIds);
  expect(q.insert).not.toHaveBeenCalled();
});
