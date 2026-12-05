/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/utils/supabase/client', () => ({
  safeGetSession: async () => ({
    ok: true,
    data: { session: { access_token: 'tok-admin-a', user: { id: 'admin-a' } } },
  }),
}));

const UnhandledAlignmentRequestsSection = require('./UnhandledAlignmentRequestsSection').default as typeof import('./UnhandledAlignmentRequestsSection').default;

const requestRow = (overrides: Record<string, unknown>) => ({
  id: 'req-1',
  caseId: 'case-1',
  requestedBy: null,
  requesterName: null,
  summary: '起きたこと：面談で売上の話だけが出た',
  requestedAt: '2026-12-04T01:00:00Z',
  status: 'pending',
  handledBy: null,
  handledAt: null,
  adminNote: null,
  createdAt: '2026-12-04T01:00:00Z',
  updatedAt: '2026-12-04T01:00:00Z',
  messages: [],
  case: {
    id: 'case-1',
    counterpartyType: 'manager',
    visibilityMode: 'named',
    createdAt: '2026-12-04T01:00:00Z',
    createdBy: 'emp-1',
    posterName: null,
  },
  ...overrides,
});

function jsonResponse(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

function setupFetch(requests: unknown[]) {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (method === 'GET') {
      return jsonResponse({ requests, admins: [{ id: 'admin-a', name: '管理者A' }, { id: 'admin-b', name: '管理者B' }] });
    }
    return jsonResponse({ ok: true });
  }) as unknown as typeof fetch;
  return calls;
}

describe('管理者の依頼一覧：担当・返答・完了・氏名の表示', () => {
  it.each(['pending', 'reviewing', 'scheduled', 'on_hold', 'resolved'])('%s の依頼から状態を変更せず論点案を開ける', async (status) => {
    const calls = setupFetch([requestRow({ status })]);
    const open = jest.fn();
    render(<UnhandledAlignmentRequestsSection companyId="company-a" onCreateTopicDraft={open} />);
    fireEvent.click(await screen.findByRole('button', { name: 'AI論点案を作成' }));
    expect(open).toHaveBeenCalledWith({ id: 'req-1', summary: '起きたこと：面談で売上の話だけが出た' });
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('氏名付きの依頼で氏名が入っていないときは「匿名」ではなく「氏名未入力」と表示する', async () => {
    setupFetch([requestRow({ requesterName: null })]);
    render(<UnhandledAlignmentRequestsSection companyId="company-a" />);
    expect((await screen.findAllByText(/氏名未入力/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('匿名')).toBeNull();
  });

  it('担当を別の管理者に変更できる（担当の指定を送る）', async () => {
    const calls = setupFetch([requestRow({ handledBy: 'admin-a' })]);
    render(<UnhandledAlignmentRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText('起きたこと：面談で売上の話だけが出た'));

    const select = screen.getByDisplayValue('自分');
    fireEvent.change(select, { target: { value: 'admin-b' } });
    fireEvent.click(screen.getByRole('button', { name: '担当を変更' }));

    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.body?.action === 'assign' && c.body?.assigneeId === 'admin-b')).toBe(true),
    );
  });

  it('本人へ返す文章を送り、完了まで保存する（返答と完了は同じ送信で行う）', async () => {
    const calls = setupFetch([requestRow({})]);
    render(<UnhandledAlignmentRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText('起きたこと：面談で売上の話だけが出た'));

    fireEvent.change(screen.getByPlaceholderText('本人に伝える内容を書いてください'), {
      target: { value: '来週すり合わせの場を設けます。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '返答して完了する' }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url.endsWith('/admin/requests/req-1/reply') &&
            c.body?.body === '来週すり合わせの場を設けます。' &&
            c.body?.complete === true,
        ),
      ).toBe(true),
    );
  });

  it('返答が空のときは送らず、入力を求める', async () => {
    const calls = setupFetch([requestRow({})]);
    render(<UnhandledAlignmentRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText('起きたこと：面談で売上の話だけが出た'));

    fireEvent.click(screen.getByRole('button', { name: '返答を送る' }));

    expect(await screen.findByText('本人へ返す文章を入力してください。')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('管理者メモは、本人の返答とは別の欄で保存する', async () => {
    const calls = setupFetch([requestRow({ adminNote: '社内のメモ' })]);
    render(<UnhandledAlignmentRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText('起きたこと：面談で売上の話だけが出た'));

    expect(screen.getByText('管理者メモは本人には表示されません')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'メモを保存' }));

    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.body && 'adminNote' in c.body && c.body.status === undefined)).toBe(true),
    );
  });
});
