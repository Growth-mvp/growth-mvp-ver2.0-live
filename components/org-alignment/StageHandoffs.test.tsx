/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.doMock('@/utils/supabase/client', () => ({
  safeGetSession: async () => ({ ok: true, data: { session: { access_token: 'token' } } }),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { StageHandoffInbox } = require('./StageHandoffs') as typeof import('./StageHandoffs');

const PUB = '2026-12-01T00:00:00.000000+00:00';
const candidate = {
  id: '10000000-0000-4000-8000-000000000003', shared_topic_id: '10000000-0000-4000-8000-000000000002',
  target_stage: 'stage3', title: '営業業務の効率化', summary: '見積作業を減らす', owner: null, due_date: null,
  status: 'pending', source_published_at: PUB, adopted_destination: null, disposition: null, disposition_reason: null,
  disposition_owner: null, disposition_due_date: null, decided_at: null,
  org_alignment_shared_topics: { title: '営業の手戻り', published_at: PUB },
};

let listed = [candidate];
let postResult: { status: number; body: object } = { status: 200, body: { result: { status: 'closed' } } };
const respond = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body });
const fetchMock = jest.fn(async (_url: string, init?: { method?: string }) => (
  init?.method === 'POST' ? respond(postResult.status, postResult.body) : respond(200, { candidates: listed, canAdopt: true, projects: [] })
));

beforeEach(() => {
  listed = [candidate];
  postResult = { status: 200, body: { result: { status: 'closed' } } };
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const renderInbox = (stage: 'stage3' | 'stage4' = 'stage3') => render(
  <StageHandoffInbox companyId="10000000-0000-4000-8000-000000000001" strategyId="10000000-0000-4000-8000-000000000004"
    stage={stage} selectedCandidateId={null} />,
);

const postedBody = () => JSON.parse((fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')?.[1] as { body: string }).body);

test('プロジェクト化しないは4種の対応方法を示し、通常業務では担当者を必須にする', async () => {
  renderInbox();
  fireEvent.click(await screen.findByRole('button', { name: 'プロジェクト化しない' }));
  expect(screen.getByLabelText('すり合わせによって解決済み')).toBeTruthy();
  expect(screen.getByLabelText('通常業務の中で対応する')).toBeTruthy();
  expect(screen.getByLabelText('現時点では対応を見送る')).toBeTruthy();
  expect(screen.getByLabelText('その他')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('通常業務の中で対応する'));
  expect(screen.getByLabelText(/担当者/).hasAttribute('required')).toBe(true);
});

test('対応結果を確定すると、候補は一覧から消える', async () => {
  renderInbox();
  fireEvent.click(await screen.findByRole('button', { name: 'プロジェクト化しない' }));
  fireEvent.click(screen.getByLabelText('現時点では対応を見送る'));
  fireEvent.change(screen.getByLabelText(/判断理由・対応内容/), { target: { value: '次期の計画で再検討する' } });
  listed = [];
  fireEvent.click(screen.getByRole('button', { name: '対応結果を確定する' }));

  await waitFor(() => expect(screen.queryByRole('form', { name: 'プロジェクト化しない' })).toBeNull());
  expect(postedBody()).toMatchObject({ action: 'dispose', candidateId: candidate.id, stage: 'stage3',
    disposition: 'deferred', reason: '次期の計画で再検討する', publishedAt: PUB });
  expect(screen.queryByRole('heading', { name: '営業業務の効率化' })).toBeNull();
});

test('保存に失敗したときは候補とダイアログが残り、理由を表示する', async () => {
  renderInbox();
  fireEvent.click(await screen.findByRole('button', { name: 'プロジェクト化しない' }));
  fireEvent.click(screen.getByLabelText('その他'));
  fireEvent.change(screen.getByLabelText(/判断理由・対応内容/), { target: { value: '別の理由' } });
  postResult = { status: 409, body: { error: 'この候補はすでに別の対応方法で処理されています。' } };
  fireEvent.click(screen.getByRole('button', { name: '対応結果を確定する' }));

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByText('この候補はすでに別の対応方法で処理されています。')).toBeTruthy();
  expect(screen.getByRole('form', { name: 'プロジェクト化しない' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: '営業業務の効率化' })).toBeTruthy();
});

test('STAGE4では「実行計画に反映しない」として、対応方法の選択肢を出さない', async () => {
  listed = [{ ...candidate, target_stage: 'stage4' }];
  renderInbox('stage4');
  fireEvent.click(await screen.findByRole('button', { name: '実行計画に反映しない' }));
  expect(screen.queryByLabelText('現時点では対応を見送る')).toBeNull();
  fireEvent.change(screen.getByLabelText(/判断理由・対応内容/), { target: { value: '今期は対象外' } });
  fireEvent.click(screen.getByRole('button', { name: '対応結果を確定する' }));
  await waitFor(() => expect(postedBody()).toMatchObject({ disposition: 'not_reflected', stage: 'stage4' }));
});
