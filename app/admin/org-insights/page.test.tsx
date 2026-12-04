/**
 * @jest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react';

jest.doMock('@/app/admin/AdminGuard', () => ({ __esModule: true, default: ({ children }: { children: unknown }) => children }));
jest.doMock('@/utils/supabase/client', () => ({
  safeGetSession: async () => ({ ok: true, data: { session: { access_token: 'token' } } }),
}));
jest.doMock('@/store/userStore', () => ({ useUserStore: () => ({ companyId: 'company-id' }) }));
jest.doMock('@/store/strategyStore', () => ({ useStrategyStore: () => ({ strategyId: 'strategy-id' }) }));
jest.doMock('@/components/org-alignment/UnhandledAlignmentRequestsSection', () => ({ __esModule: true, default: () => null }));
jest.doMock('@/components/org-alignment/TopicPublicationPanel', () => ({ __esModule: true, default: () => null }));
jest.doMock('recharts', () => ({}));

let OrgAlignmentAdminInsightsPage: typeof import('./page').default;
beforeAll(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  OrgAlignmentAdminInsightsPage = require('./page').default;
});

const BANNER = /AIによる全社再集計は停止中です/;

function respondWith(body: unknown, ok = true) {
  global.fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as unknown as typeof fetch;
}

describe('管理画面のAI再集計停止バナー', () => {
  test('AI再集計が無効なら停止中の案内と、手動作成への入口を表示する', async () => {
    respondWith({ insight: null, generationEnabled: false });
    render(<OrgAlignmentAdminInsightsPage />);
    expect(await screen.findByText(BANNER)).toBeTruthy();
    expect(screen.getByText(/個人の投稿を外部AIへ送らず/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '全社論点を手動で作成' })).toBeTruthy();
  });

  test('AI再集計が有効なら停止中の案内は表示しない', async () => {
    respondWith({ insight: null, generationEnabled: true });
    render(<OrgAlignmentAdminInsightsPage />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull());
  });

  test('状態の取得に失敗しても、停止中の案内を表示する（既定で停止側）', async () => {
    respondWith({ error: 'failed' }, false);
    render(<OrgAlignmentAdminInsightsPage />);
    expect(await screen.findByText(BANNER)).toBeTruthy();
  });
});
