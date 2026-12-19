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
    return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const source = {
  situationText: '納期を決める前に生産能力を確認したい',
  myRecognitionText: '現場の余裕を大切にしたい',
  aiResult: {
    title: '納期判断の連携',
    participantRecognitionHypothesis: '関係者は顧客対応の速度を重視している可能性があります',
    companyRecognition: '納期合意の手順を確認する必要があります',
  },
};

describe('AI analysis to consented organization knowledge', () => {
  it('does not persist the generated share draft when cancelled', async () => {
    const calls = setupFetch();
    render(<Panel sourceCaseId="case-a" source={source} />);
    fireEvent.click(await screen.findByRole('button', { name: 'AIが整理した共有内容を確認する' }));
    expect(screen.getByLabelText('この内容の保存と管理者による確認に同意する')).toHaveProperty('checked', false);
    expect(screen.getByLabelText(/他の社員へのAI経営コンサルタント/)).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('reuses the existing analysis without re-entry and keeps AI reuse optional and unchecked', async () => {
    const calls = setupFetch();
    render(<Panel sourceCaseId="case-a" source={source} />);
    fireEvent.click(await screen.findByRole('button', { name: 'AIが整理した共有内容を確認する' }));
    const voice = screen.getByLabelText(/社員の声/);
    expect((voice as HTMLTextAreaElement).value).toBe('現場の余裕を大切にしたい');
    fireEvent.click(screen.getByLabelText('この内容の保存と管理者による確認に同意する'));
    fireEvent.click(screen.getByRole('button', { name: '確認した内容を登録する' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const saved = calls.find((call) => call.method === 'POST');
    expect(saved?.body).toMatchObject({ sourceCaseId: 'case-a', shareConsent: true, aiReuseConsent: false });
    expect(saved?.body?.structuredContent).toMatchObject({ employeeVoice: '現場の余裕を大切にしたい' });
  });
});
