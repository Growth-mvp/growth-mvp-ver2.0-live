/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';

jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'member' } } } }) } },
}));
jest.mock('@/lib/plans/export/downloadPlanPdf', () => ({ downloadPlanPdf: jest.fn().mockResolvedValue(undefined) }));
const { ProjectMeetings } = require('./ProjectMeetings') as typeof import('./ProjectMeetings');
const { downloadPlanPdf } = require('@/lib/plans/export/downloadPlanPdf') as typeof import('@/lib/plans/export/downloadPlanPdf');

const props = {
  companyId: '00000000-0000-4000-8000-000000000001',
  strategyId: '00000000-0000-4000-8000-000000000002',
  departmentId: 'dept-1', projectId: 'project-1',
  userId: 'member', onHelpRequest: jest.fn(),
};
const minutes = { progress: '進捗', decisions: '決定', nextActions: '担当A・期限3月', helpRequest: '物流部に作業を依頼' };
const response = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body });
const mockFetch = jest.fn();
const start = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'ミーティングを始める' }));
  return screen.findByLabelText('会議メモ');
};

describe('プロジェクトミーティング', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    sessionStorage.clear();
    global.fetch = mockFetch;
    useSelectedProjectStore.getState().setMeetingCapture(null);
    window.confirm = jest.fn(() => true);
  });

  it('会議メモを追記、AIで生成、下書きを保存して再読込できる。協力依頼は共有欄に渡すだけ', async () => {
    const drafts: unknown[] = [];
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/generate')) return response({ minutes });
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        const row = {
          id: body.meetingId, meeting_date: body.meetingDate, participants: body.participants,
          participant_ids: body.participantIds, notes: body.notes, minutes: body.minutes,
          version: 1, status: body.status, updated_at: '2026-12-14T04:00:00Z',
        };
        drafts.push(row);
        return response({ meeting: row });
      }
      return response({ published: [], drafts, canManage: true });
    });

    const result = render(<ProjectMeetings {...props} />);
    await start();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    act(() => { expect(useSelectedProjectStore.getState().meetingCapture?.note('試験完了')).toBe(true); });
    fireEvent.click(screen.getByRole('button', { name: 'ミーティング終了・議事録作成' }));
    await waitFor(() => expect((screen.getByLabelText('進捗・課題') as HTMLTextAreaElement).value).toBe('進捗'));
    fireEvent.click(screen.getByRole('button', { name: '協力依頼を共有欄に下書き' }));
    expect(props.onHelpRequest).toHaveBeenCalledWith(minutes.helpRequest);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '下書き保存' }));
    await screen.findByText(/下書き保存済み/);
    expect((screen.getByLabelText('会議メモ') as HTMLTextAreaElement).value).toBe('試験完了');
    result.unmount();

    render(<ProjectMeetings {...props} />);
    await screen.findByLabelText('会議メモ');
    expect((screen.getByLabelText('決定事項') as HTMLTextAreaElement).value).toBe('決定');
  });

  it('生成失敗後に会議メモを保持し、会議を変えた後に古い生成結果を反映しない', async () => {
    let complete: ((result: ReturnType<typeof response>) => void) | undefined;
    mockFetch.mockImplementation((url: string) => url.endsWith('/generate')
      ? new Promise((resolve) => { complete = resolve; })
      : Promise.resolve(response({ published: [], drafts: [], canManage: true })));

    const view = render(<ProjectMeetings {...props} />);
    await start();
    fireEvent.change(screen.getByLabelText('会議メモ'), { target: { value: '残すメモ' } });
    fireEvent.click(screen.getByRole('button', { name: 'ミーティング終了・議事録作成' }));
    await waitFor(() => expect(complete).toBeDefined());
    await act(async () => complete?.(response({}, false, 502)));
    await screen.findByRole('alert');
    expect((screen.getByLabelText('会議メモ') as HTMLTextAreaElement).value).toBe('残すメモ');

    complete = undefined;
    fireEvent.click(screen.getByRole('button', { name: '議事録を作成する' }));
    await waitFor(() => expect(complete).toBeDefined());
    view.unmount();
    await act(async () => complete?.(response({ minutes })));
    render(<ProjectMeetings {...props} />);
    expect((await screen.findByLabelText('会議メモ') as HTMLTextAreaElement).value).toBe('残すメモ');
    expect((screen.getByLabelText('決定事項') as HTMLTextAreaElement).value).toBe('');
    expect(useSelectedProjectStore.getState().meetingCapture).toBeNull();
  });

  it('確定済み議事録を書面形式で表示し、同じ内容をPDF出力できる', async () => {
    const publishedMinutes = { ...minutes, nextMeeting: '2027-01-20 10:00・品質条件の確認' };
    mockFetch.mockResolvedValue(response({
      published: [{ id: 'm1', meeting_date: '2027-01-08', participants: '田中、佐藤', participant_ids: [], minutes: publishedMinutes, version: 2, status: 'published', updated_at: '2027-01-08T01:00:00Z' }],
      drafts: [], canManage: true,
    }));
    render(<ProjectMeetings {...props} companyName="日本製罐株式会社" departmentName="製造部" projectTitle="18L缶採算" />);
    expect(await screen.findByRole('heading', { name: 'プロジェクトミーティング議事録' })).toBeTruthy();
    expect(screen.getByText('5. 次回ミーティング')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'PDFをダウンロード' }));
    await waitFor(() => expect(downloadPlanPdf).toHaveBeenCalledTimes(1));
    const [doc] = (downloadPlanPdf as jest.Mock).mock.calls[0];
    expect(JSON.stringify(doc)).toContain('品質条件の確認');
    expect(JSON.stringify(doc)).toContain('日本製罐株式会社');
  });
});
