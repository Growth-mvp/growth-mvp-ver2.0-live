/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/utils/supabase/client', () => ({
  safeGetSession: async () => ({
    ok: true,
    data: { session: { access_token: 'tok-emp', user: { id: 'emp-1' } } },
  }),
}));

const OrgAlignmentMyRequestsSection = require('./OrgAlignmentMyRequestsSection').default as typeof import('./OrgAlignmentMyRequestsSection').default;

const myRequest = (overrides: Record<string, unknown>) => ({
  id: 'req-me',
  summary: '起きたこと：面談で売上の話だけが出た',
  visibilityMode: 'anonymous',
  requestedAt: '2026-12-04T01:00:00Z',
  status: 'reviewing',
  statusLabel: '対応中',
  hasUnreadReply: true,
  messages: [
    { id: 'm1', senderRole: 'admin', body: '来週すり合わせます。', createdAt: '2026-12-04T02:00:00Z' },
  ],
  ...overrides,
});

function setupFetch(requests: unknown[]) {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (method === 'GET') return { ok: true, status: 200, json: async () => ({ requests }) } as unknown as Response;
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

describe('社員の依頼の状況と返答', () => {
  it('管理者からの返答があるときは「返答あり」を表示し、開くと既読にする', async () => {
    const calls = setupFetch([myRequest({})]);
    render(<OrgAlignmentMyRequestsSection companyId="company-a" />);

    expect(await screen.findByText('返答あり')).toBeTruthy();
    fireEvent.click(screen.getByText(/起きたこと：面談で売上の話だけが出た/));

    expect(await screen.findByText('来週すり合わせます。')).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/requests/req-me/read'))).toBe(true));
  });

  it('追加の確認を送る（完了した依頼には欄を出さない）', async () => {
    const calls = setupFetch([myRequest({ hasUnreadReply: false })]);
    render(<OrgAlignmentMyRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText(/起きたこと：面談で売上の話だけが出た/));

    fireEvent.change(screen.getByPlaceholderText('管理者への追加の確認や補足を書いてください'), {
      target: { value: '日程の候補を教えてください。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '送信する' }));

    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'POST' && c.url.endsWith('/requests/req-me/messages') && c.body?.body === '日程の候補を教えてください。'),
      ).toBe(true),
    );
  });

  it('完了した依頼には、追加の確認の欄を出さない', async () => {
    setupFetch([myRequest({ status: 'resolved', statusLabel: '完了', hasUnreadReply: false })]);
    render(<OrgAlignmentMyRequestsSection companyId="company-a" />);
    fireEvent.click(await screen.findByText(/起きたこと：面談で売上の話だけが出た/));

    expect(await screen.findByText('来週すり合わせます。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '送信する' })).toBeNull();
  });
});
