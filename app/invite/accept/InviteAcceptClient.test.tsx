/**
 * @jest-environment jsdom
 */
import { StrictMode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';

const getSession = jest.fn();

const jsonResponse = (body: unknown, status: number) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: (...args: unknown[]) => getSession(...args), signOut: jest.fn() } },
}));
jest.mock('@/lib/auth/inviteCookieClient', () => ({ clearInviteCookie: jest.fn() }));

describe('InviteAcceptClient（StrictMode）', () => {
  const originalFetch = global.fetch;
  let InviteAcceptClient: () => JSX.Element;

  beforeAll(() => {
    // モック登録後に読み込むため require を使う（esbuild は jest.mock を巻き上げない）
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    InviteAcceptClient = require('./InviteAcceptClient').default;
  });

  beforeEach(() => {
    getSession.mockResolvedValue({ data: { session: null } });
    window.history.replaceState(null, '', '/invite/accept');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('招待情報の取得が失敗したら、スピナーを消してエラーを表示する', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({ error: 'token_required', message: 'Token is required' }, 400)
    ) as unknown as typeof fetch;

    render(
      <StrictMode>
        <InviteAcceptClient />
      </StrictMode>
    );

    await waitFor(() => expect(screen.queryByText('招待内容を確認しています...')).toBeNull());
    expect(screen.getByText(/招待の情報が見つかりません/)).toBeTruthy();
  });

  it('招待情報の取得が成功したら、受諾フォームを表示する', async () => {
    global.fetch = jest.fn(async () =>
      jsonResponse({ ok: true,
          email: 'invitee@example.com',
          companyId: 'c1',
          companyName: 'テスト株式会社',
          role: 'member',
          expiresAt: '2099-01-01T00:00:00Z',
        }, 200)
    ) as unknown as typeof fetch;

    render(
      <StrictMode>
        <InviteAcceptClient />
      </StrictMode>
    );

    await waitFor(() => expect(screen.queryByText('招待内容を確認しています...')).toBeNull());
    expect(screen.getByText('テスト株式会社')).toBeTruthy();
    expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('新しいfragmentリンクはトークンをURLから消してsame-origin POSTでcookie交換してから招待情報を読む', async () => {
    const token = 'b2'.repeat(32);
    window.history.replaceState(null, '', `/invite/accept#token=${token}`);
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200))
      .mockResolvedValueOnce(jsonResponse({ ok: true,
        email: 'invitee@example.com',
        companyId: 'c1',
        companyName: 'テスト株式会社',
        role: 'member',
        expiresAt: '2099-01-01T00:00:00Z',
      }, 200));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<InviteAcceptClient />);

    await waitFor(() => expect(screen.getByText('テスト株式会社')).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/invites/handoff');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/invites/info');
    expect(window.location.hash).toBe('');
  });

  it('セッション確認が応答しなくても、無限にスピナーを表示しない', async () => {
    jest.useFakeTimers();
    getSession.mockReturnValue(new Promise(() => {}));
    global.fetch = jest.fn(async () =>
      jsonResponse({ ok: true,
          email: 'invitee@example.com',
          companyId: 'c1',
          companyName: 'テスト株式会社',
          role: 'member',
          expiresAt: '2099-01-01T00:00:00Z',
        }, 200)
    ) as unknown as typeof fetch;

    render(
      <StrictMode>
        <InviteAcceptClient />
      </StrictMode>
    );

    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(screen.queryByText('招待内容を確認しています...')).toBeNull());
    expect(screen.getByText(/ログイン状態の確認/)).toBeTruthy();
    jest.useRealTimers();
  });
});
