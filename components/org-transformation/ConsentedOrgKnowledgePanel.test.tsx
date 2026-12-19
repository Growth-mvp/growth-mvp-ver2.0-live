/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/utils/supabase/client', () => ({ safeGetSession: async () => ({ ok: true, data: { session: { access_token: 'fixture-token' } } }) }));
jest.mock('@/store/userStore', () => ({ useUserStore: (selector: (state: { companyId: string }) => unknown) => selector({ companyId: 'company-a' }) }));

const Panel = require('./ConsentedOrgKnowledgePanel').default as typeof import('./ConsentedOrgKnowledgePanel').default;

function setupFetch() {
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  global.fetch = jest.fn(async (url, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), method, body });
    const data = String(url).endsWith('/share-draft')
      ? { title: '納期判断の連携', content: { employeeVoice: '生産の余裕を重視する意見', reportedEvents: '能力確認前に納期が決まるという本人の報告', differentCriteria: '顧客対応の速度と生産の安定性の判断基準の違い', recognitionGap: '事前調整の手順に認識差がある可能性', counterpartyHypothesis: '生産側は品質や負荷を懸念する可能性があるという未確認仮説', aiView: '判断基準を共有する必要があります' }, needsReview: false }
      : { items: [] };
    return { ok: true, status: 200, json: async () => data } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

describe('AI analysis to consented organization knowledge', () => {
  it('does not persist the generated share draft when cancelled', async () => {
    const calls = setupFetch();
    render(<Panel sourceCaseId="case-a" />);
    fireEvent.click(await screen.findByRole('button', { name: 'AIが整理した共有内容を確認する' }));
    await screen.findByRole('dialog');
    expect(screen.getByLabelText('この内容の保存と管理者による確認に同意する')).toHaveProperty('checked', false);
    expect(screen.getByLabelText(/他の社員へのAI経営コンサルタント/)).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(calls.some((call) => call.method === 'POST' && !call.url.endsWith('/share-draft'))).toBe(false);
  });

  it('reuses the existing analysis without re-entry and keeps AI reuse optional and unchecked', async () => {
    const calls = setupFetch();
    render(<Panel sourceCaseId="case-a" />);
    fireEvent.click(await screen.findByRole('button', { name: 'AIが整理した共有内容を確認する' }));
    await screen.findByRole('dialog');
    const voice = screen.getByLabelText(/社員の声/);
    expect((voice as HTMLTextAreaElement).value).toBe('生産の余裕を重視する意見');
    expect(calls.find((call) => call.url.endsWith('/share-draft'))?.body).toEqual({ companyId: 'company-a' });
    fireEvent.click(screen.getByLabelText('この内容の保存と管理者による確認に同意する'));
    fireEvent.click(screen.getByRole('button', { name: '確認した内容を登録する' }));
    await waitFor(() => expect(calls.some((call) => call.url === '/api/org-alignment/consented-knowledge')).toBe(true));
    const saved = calls.find((call) => call.method === 'POST' && call.url === '/api/org-alignment/consented-knowledge');
    expect(saved?.body).toMatchObject({ sourceCaseId: 'case-a', shareConsent: true, aiReuseConsent: false });
    expect(saved?.body?.structuredContent).toMatchObject({ employeeVoice: '生産の余裕を重視する意見' });
  });
});
