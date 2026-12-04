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

const STOP_NOTE = /AIによる全社再集計は停止中です/;
const bannerButton = () => screen.queryByRole('button', { name: '全社論点を手動で作成' });

function respondWith(body: unknown, ok = true) {
  global.fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as unknown as typeof fetch;
}

describe('管理画面のAI再集計停止バナー', () => {
  test('AI再集計が無効なら停止中のバナーと手動作成への入口を表示し、操作ガイドにも停止中を書く', async () => {
    respondWith({ insight: null, generationEnabled: false });
    render(<OrgAlignmentAdminInsightsPage />);
    await waitFor(() => expect(bannerButton()).toBeTruthy());
    expect(screen.getByText(/管理者は投稿本文を使わず/)).toBeTruthy();
    expect(screen.getAllByText(STOP_NOTE).length).toBe(2);
  });

  test('AI再集計が有効なら、バナーも操作ガイドの停止中の文も表示しない', async () => {
    respondWith({ insight: null, generationEnabled: true });
    render(<OrgAlignmentAdminInsightsPage />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await waitFor(() => expect(bannerButton()).toBeNull());
    expect(screen.queryByText(STOP_NOTE)).toBeNull();
  });

  test('状態の取得に失敗しても、停止中のバナーを表示する（既定で停止側）', async () => {
    respondWith({ error: 'failed' }, false);
    render(<OrgAlignmentAdminInsightsPage />);
    await waitFor(() => expect(bannerButton()).toBeTruthy());
  });
});
