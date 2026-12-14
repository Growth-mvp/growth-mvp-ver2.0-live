import { z } from 'zod';

const id = z.string().trim().min(1).max(100);
export const projectMeetingScope = z.object({
  companyId: z.string().uuid(),
  strategyId: z.string().uuid(),
  departmentId: id,
  projectId: id,
});
export type ProjectMeetingScope = z.infer<typeof projectMeetingScope>;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const utc = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(utc.getTime()) && utc.toISOString().slice(0, 10) === value;
});
const notes = z.string().max(16_000);
const minutesText = z.string().trim().max(3500);

export const projectMeetingMinutes = z.object({
  progress: minutesText,
  decisions: minutesText,
  nextActions: minutesText,
  helpRequest: z.string().trim().max(1200),
});
export type ProjectMeetingMinutes = z.infer<typeof projectMeetingMinutes>;

export const emptyMeetingMinutes: ProjectMeetingMinutes = { progress: '', decisions: '', nextActions: '', helpRequest: '' };

export const projectMeetingWrite = projectMeetingScope.extend({
  meetingId: z.string().uuid(),
  expectedVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  meetingDate: date,
  participants: z.string().trim().max(1000),
  participantIds: z.array(z.string().uuid()).max(50),
  notes,
  minutes: projectMeetingMinutes,
  status: z.enum(['draft', 'published']),
});
export const projectMeetingGenerate = projectMeetingScope.extend({ notes: notes.refine((s) => !!s.trim()) });

export type ProjectMeeting = {
  id: string;
  meeting_date: string;
  participants: string;
  participant_ids: string[];
  notes?: string;
  minutes: ProjectMeetingMinutes;
  version: number;
  status: 'draft' | 'published';
  updated_at: string;
};

export function projectMeetingDate(now = new Date()): string {
  return new Intl.DateTimeFormat('fr-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function projectMeetingCommand(text: string): 'notes' | 'generate' | null {
  const value = text.trim();
  if (/^(?:今日の|この会議の|会議の)?議事録を(?:作って|つくって|作成して|まとめて)[。！!]*$/.test(value)) return 'generate';
  return /^(?:会議メモ[：:]|[・●]|[-*]\s)/.test(value) ? 'notes' : null;
}

export function canManageProjectMeeting(
  userId: string,
  membership: { role: string; departmentId?: string | null },
  departmentId: string,
  projectOwnerId: unknown,
): boolean {
  return membership.role === 'admin' ||
    (membership.role === 'manager' && membership.departmentId === departmentId) ||
    (typeof projectOwnerId === 'string' && projectOwnerId === userId);
}
