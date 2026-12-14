import { canManageProjectMeeting, emptyMeetingMinutes, projectMeetingCommand, projectMeetingDate, projectMeetingWrite } from './projectMeetings';

const companyId = '00000000-0000-4000-8000-000000000001';
const strategyId = '00000000-0000-4000-8000-000000000002';
const meetingId = '00000000-0000-4000-8000-000000000003';

describe('STAGE5プロジェクトミーティング', () => {
  it('作成権限を管理者、自部門管理職、施策担当者だけに許可する', () => {
    expect(canManageProjectMeeting('u1', { role: 'admin' }, 'd1', null)).toBe(true);
    expect(canManageProjectMeeting('u1', { role: 'manager', departmentId: 'd1' }, 'd1', null)).toBe(true);
    expect(canManageProjectMeeting('u1', { role: 'manager', departmentId: 'd2' }, 'd1', null)).toBe(false);
    expect(canManageProjectMeeting('u1', { role: 'member' }, 'd1', 'u1')).toBe(true);
    expect(canManageProjectMeeting('u1', { role: 'member' }, 'd1', 'u2')).toBe(false);
  });

  it('開催日の実在性と、共有先を本人として照合できるID形式を検証する', () => {
    const draft = { companyId, strategyId, departmentId: 'd1', projectId: 'p1', meetingId, expectedVersion: 0, meetingDate: '2027-02-28', participantIds: [], participants: '田中', notes: '', minutes: emptyMeetingMinutes, status: 'draft' };
    expect(projectMeetingWrite.safeParse(draft).success).toBe(true);
    expect(projectMeetingWrite.safeParse({ ...draft, participantIds: ['田中'] }).success).toBe(false);
    expect(projectMeetingWrite.safeParse({ ...draft, meetingDate: '2027-02-29' }).success).toBe(false);
    expect(projectMeetingDate(new Date('2026-12-31T16:00:00.000Z'))).toBe('2027-01-01');
  });

  it('議事録を作る明示指示や箇条書きを受け、通常の相談は会議として扱わない', () => {
    expect(projectMeetingCommand('今日の議事録を作って。')).toBe('generate');
    expect(projectMeetingCommand('・営業部で調査する')).toBe('notes');
    expect(projectMeetingCommand('このKPIの進捗は？')).toBeNull();
  });
});
