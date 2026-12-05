/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { emptyTopicContent } from '@/lib/orgAlignment/topicPublication';
import type { TopicDraft } from '@/lib/orgAlignment/topicPublication';

jest.mock('@/utils/supabase/client', () => ({
  safeGetSession: async () => ({ ok: true, data: { session: { access_token: 'test' } } }),
}));
const TopicPublicationPanel = require('./TopicPublicationPanel').default as typeof import('./TopicPublicationPanel').default;

const request = { id: 'selected', summary: '依頼者からの共有内容' };
const topic = (id: string, content: TopicDraft['content'] = {}, state: 'draft' | 'hidden' | 'published' = 'draft'): TopicDraft => ({
  topic_id: id, request_id: id, revision: 0, content,
  org_alignment_shared_topics: { publication_state: state, title: '全社論点の下書き' },
});

function mockEndpoint(drafts: TopicDraft[]) {
  const saved = { ...emptyTopicContent, title: '提案時間の確保', summary: '繁忙時の優先順位', companyAxis: '準備時間の基準', decision: '未決定' };
  const calls: Array<Record<string, unknown>> = [];
  global.fetch = jest.fn(async (_url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body) calls.push(body);
    const result = body ? { topicId: 'result', revision: 1, content: saved } : { drafts };
    return { ok: true, json: async () => result } as Response;
  });
  return calls;
}

test('開く・戻る・開き直すだけなら保存しない。4件の空の下書きは一覧に出さず、内容のある論点は残す', async () => {
  const drafts = [
    ...['a', 'b', 'c', 'd'].map((id) => topic(id)),
    topic('published', { title: '経営と現場の認識差' }, 'published'),
    topic('partial', { summary: '入力済みの本文' }),
    topic('hidden', { title: '以前公開した論点' }, 'hidden'),
  ];
  const writes = mockEndpoint(drafts);
  const first = render(<TopicPublicationPanel companyId="company" request={request} />);
  await screen.findByDisplayValue(request.summary);
  expect(screen.queryByRole('button', { name: /全社論点の下書き/ })).toBeNull();
  for (const name of ['経営と現場の認識差（公開中）', '入力済みの本文（下書き）', '以前公開した論点（非公開）']) {
    expect(screen.getByRole('button', { name })).toBeTruthy();
  }
  expect(screen.queryByLabelText('論点名')).toBeNull();
  first.unmount();
  render(<TopicPublicationPanel companyId="company" request={request} />);
  await screen.findByDisplayValue(request.summary);
  expect(writes).toEqual([]);
});

test('初回は確認した文章で一件生成し、開き直すと同じ依頼の編集内容になる', async () => {
  const writes = mockEndpoint([]);
  const first = render(<TopicPublicationPanel companyId="company" request={request} />);
  fireEvent.change(await screen.findByLabelText('AIに渡す文章'), { target: { value: '管理者が確認した文章' } });
  fireEvent.click(screen.getByRole('button', { name: '確認した文章をAIへ送り論点案を作る' }));
  await screen.findByRole('button', { name: '提案時間の確保（下書き）' });
  expect(writes).toEqual([{ action: 'generate_from_request', requestId: request.id, expectedRevision: null, sourceText: '管理者が確認した文章', sanitizedConfirmed: true }]);
  expect(screen.queryByRole('button', { name: '全社に公開' })).toBeNull();
  first.unmount();
  const existing = mockEndpoint([topic('other', { title: 'ほかの論点' }), topic(request.id, { title: '以前の編集内容' })]);
  render(<TopicPublicationPanel companyId="company" request={request} />);
  await waitFor(() => expect((screen.getByLabelText('論点名') as HTMLInputElement).value).toBe('以前の編集内容'));
  expect(existing).toEqual([]);
});
