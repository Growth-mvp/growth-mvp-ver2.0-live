export {};

import { createGptLiveSession, LIVE_DENY_MESSAGES, spokenSummary, type GptLiveDeps } from './gptLiveSession';

type Env = {
  onHidden: () => void;
  onVisible: () => void;
  onPageHide: () => void;
  onAuthChange: (event: string, userId: string | null) => void;
};

function setup(overrides: Partial<{ postStatus: number; postBody: unknown; session: { accessToken: string; userId: string } | null }> = {}) {
  const releases: Array<{ accessToken: string; reservationId: string }> = [];
  const envRef: { current: Env | null } = { current: null };
  const channel = {
    readyState: 'closed' as string,
    send: jest.fn(),
    close: jest.fn(),
    onmessage: null as null | ((e: { data: unknown }) => void),
    onopen: null as null | (() => void),
    onerror: null as null | (() => void),
  };
  const connection = {
    connectionState: 'new',
    ontrack: null,
    onconnectionstatechange: null as null | (() => void),
    addTrack: jest.fn(),
    createDataChannel: jest.fn(() => channel),
    createOffer: jest.fn(async () => ({ sdp: 'offer' })),
    setLocalDescription: jest.fn(async () => undefined),
    setRemoteDescription: jest.fn(async () => undefined),
    getSenders: () => [],
    close: jest.fn(),
  };
  const deps = {
    getSession: jest.fn(async () => (overrides.session === undefined ? { accessToken: 'tok', userId: 'user-1' } : overrides.session)),
    getMicrophone: jest.fn(async () => ({ getTracks: () => [], getAudioTracks: () => [] })),
    createConnection: jest.fn(() => connection),
    createAudioElement: jest.fn(() => ({ pause: jest.fn(), remove: jest.fn(), srcObject: null, autoplay: false, setAttribute: jest.fn() })),
    postSession: jest.fn(async () => new Response(
      JSON.stringify(overrides.postBody ?? { sdp: 'answer', reservationId: 'res-1' }),
      { status: overrides.postStatus ?? 200 },
    )),
    releaseReservation: jest.fn((input: { accessToken: string; reservationId: string }) => { releases.push(input); }),
    newId: () => 'req-1',
    setTimer: jest.fn((_cb: () => void, _ms: number) => 1),
    clearTimer: jest.fn(),
    now: () => 0,
    logError: jest.fn(),
    subscribeEnvironment: jest.fn((handlers: Env) => { envRef.current = handlers; return () => undefined; }),
  };
  const session = createGptLiveSession(deps as unknown as GptLiveDeps);
  return { session, deps, releases, env: envRef, channel, connection };
}

const TARGET = { companyId: 'co-1', strategyId: 'st-1' };
const LOCATION = { userId: 'user-1', pathname: '/stage2' };

describe('音声セッションの開始と予約の解放', () => {
  it('starts, keeps the reservation, and releases it once when the user stops', async () => {
    const { session, releases } = setup();
    await session.start(TARGET);
    expect(session.getSnapshot().status).toBe('connecting');
    await session.stop();
    expect(releases).toEqual([{ accessToken: 'tok', reservationId: 'res-1' }]);
    expect(session.getSnapshot().status).toBe('off');
  });

  it('shows the plain limit message when the server denies the start', async () => {
    const { session, releases } = setup({ postStatus: 429, postBody: { error: 'quota_user' } });
    await session.start(TARGET);
    expect(session.getSnapshot()).toEqual({ status: 'error', notice: LIVE_DENY_MESSAGES.quota_user });
    expect(releases).toEqual([]);
  });

  it('reports a failed sign-in without contacting the server', async () => {
    const { session, deps } = setup({ session: null });
    await session.start(TARGET);
    expect(deps.postSession).not.toHaveBeenCalled();
    expect(session.getSnapshot().status).toBe('error');
    expect(session.getSnapshot().notice).toContain('音声対話を開始できませんでした');
  });

  it('does not start without a company and a strategy', async () => {
    const { session, deps } = setup();
    await session.start({ companyId: null, strategyId: 'st-1' });
    expect(deps.getMicrophone).not.toHaveBeenCalled();
  });
});

describe('画面の再マウントから独立していること', () => {
  it('keeps the session running when the UI detaches its handlers (unmount or re-mount)', async () => {
    const { session } = setup();
    const detachFirst = session.attach({ onTranscript: jest.fn(), onConsult: async () => null, getHistory: () => [] });
    await session.start(TARGET);
    detachFirst();
    const detachSecond = session.attach({ onTranscript: jest.fn(), onConsult: async () => null, getHistory: () => [] });
    detachSecond();
    expect(session.isActive()).toBe(true);
    expect(session.getSnapshot().status).toBe('connecting');
  });

  it('keeps the session across STAGE pages', async () => {
    const { session } = setup();
    await session.start(TARGET);
    session.reconcile({ ...TARGET, ...LOCATION, pathname: '/stage2' });
    session.reconcile({ ...TARGET, ...LOCATION, pathname: '/execution' });
    session.reconcile({ ...TARGET, ...LOCATION, pathname: '/stage6' });
    expect(session.isActive()).toBe(true);
  });
});

describe('終了条件（企業・利用者・画面・認証）', () => {
  it('stops when the company changes', async () => {
    const { session, releases } = setup();
    await session.start(TARGET);
    session.reconcile({ ...LOCATION, companyId: 'co-2', strategyId: 'st-1' });
    await Promise.resolve();
    expect(session.isActive()).toBe(false);
    expect(releases).toHaveLength(1);
  });

  it('stops when the strategy changes', async () => {
    const { session } = setup();
    await session.start(TARGET);
    session.reconcile({ ...LOCATION, companyId: 'co-1', strategyId: 'st-2' });
    expect(session.isActive()).toBe(false);
  });

  it('stops when the user on screen differs from the user who started the session', async () => {
    const { session } = setup();
    await session.start(TARGET);
    session.reconcile({ ...TARGET, userId: 'user-2', pathname: '/stage2' });
    expect(session.isActive()).toBe(false);
  });

  it('stops when leaving the STAGE pages, but not between them', async () => {
    const { session } = setup();
    await session.start(TARGET);
    session.reconcile({ ...TARGET, userId: 'user-1', pathname: '/stage2' });
    session.reconcile({ ...TARGET, userId: 'user-1', pathname: '/admin/members' });
    expect(session.isActive()).toBe(false);
  });

  it('stops on sign-out and on an account switch, but not on a token refresh for the same user', async () => {
    const { session, env } = setup();
    session.installEnvironmentListeners();
    await session.start(TARGET);
    env.current?.onAuthChange('TOKEN_REFRESHED', 'user-1');
    expect(session.isActive()).toBe(true);
    env.current?.onAuthChange('SIGNED_IN', 'user-2');
    expect(session.isActive()).toBe(false);

    await session.start(TARGET);
    env.current?.onAuthChange('SIGNED_OUT', null);
    expect(session.isActive()).toBe(false);
  });

  it('installs the environment listeners only once', () => {
    const { session, deps } = setup();
    session.installEnvironmentListeners();
    session.installEnvironmentListeners();
    expect(deps.subscribeEnvironment).toHaveBeenCalledTimes(1);
  });
});

describe('クライアント委譲', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('answers a delegation with the consult result as commentary, using the latest user turns', async () => {
    const { session, channel } = setup();
    const onConsult = jest.fn(async () => '売上は前年比で増加しています。');
    session.attach({ onTranscript: jest.fn(), onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.input_transcript.completed', transcript: '今期の売上はどうですか' }) });
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.delegation.created', delegation: { id: 'del_1', type: 'delegation', target: 'client' } }) });
    await flush();
    expect(onConsult).toHaveBeenCalledWith('今期の売上はどうですか');
    expect(channel.send).toHaveBeenCalledWith(JSON.stringify({
      type: 'session.commentary.append',
      event_id: 'req-1',
      delegation_id: 'del_1',
      content: '売上は前年比で増加しています。',
    }));
  });

  it('routes a delegation to the handlers attached most recently', async () => {
    const { session, channel } = setup();
    const first = jest.fn(async () => 'first');
    const second = jest.fn(async () => 'second');
    session.attach({ onTranscript: jest.fn(), onConsult: first, getHistory: () => [] });
    session.attach({ onTranscript: jest.fn(), onConsult: second, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.input_transcript.completed', transcript: '売上は' }) });
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.delegation.created', delegation: { id: 'del_2' } }) });
    await flush();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('売上は');
  });

  it('answers without consulting when no user turn was heard', async () => {
    const { session, channel } = setup();
    const onConsult = jest.fn(async () => 'x');
    session.attach({ onTranscript: jest.fn(), onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.delegation.created', delegation: { id: 'del_3' } }) });
    await flush();
    expect(onConsult).not.toHaveBeenCalled();
    expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('相談を処理できませんでした'));
  });
});

describe('委譲と履歴の整合', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const emitEvent = (channel: { onmessage: ((e: { data: unknown }) => void) | null }, payload: object) => {
    channel.onmessage?.({ data: JSON.stringify(payload) });
  };

  it('同じ委譲IDは一度だけ既存AIへ渡す', async () => {
    const { session, channel } = setup();
    const onConsult = jest.fn(async () => '回答');
    session.attach({ onTranscript: jest.fn(), onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_1', transcript: '売上は' });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_1' } });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_1' } });
    await flush();
    expect(onConsult).toHaveBeenCalledTimes(1);
  });

  it('同じ発話項目は一度だけ画面に登録する', async () => {
    const { session, channel } = setup();
    const onTranscript = jest.fn();
    session.attach({ onTranscript, onConsult: jest.fn(async () => null), getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_1', transcript: '売上は' });
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_1', transcript: '売上は' });
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith('user', '売上は');
  });

  it('読み上げ用の要約として話した応答は、回答として画面に二重登録しない', async () => {
    const { session, channel } = setup();
    const onTranscript = jest.fn();
    session.attach({ onTranscript, onConsult: jest.fn(async () => '売上は増加しています。'), getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_1', transcript: '売上は' });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_1' } });
    await flush();
    emitEvent(channel, { type: 'response.created', response: { id: 'resp_c' } });
    emitEvent(channel, { type: 'session.output_transcript.completed', item_id: 'out_1', response_id: 'resp_c', transcript: '売上は増加しています。' });
    emitEvent(channel, { type: 'response.done', response: { id: 'resp_c' } });
    expect(onTranscript).not.toHaveBeenCalledWith('assistant', expect.anything());
  });

  it('GPT-Live が直接話した応答は、一度だけ画面に登録する', async () => {
    const { session, channel } = setup();
    const onTranscript = jest.fn();
    session.attach({ onTranscript, onConsult: jest.fn(async () => null), getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, { type: 'response.created', response: { id: 'resp_d' } });
    emitEvent(channel, { type: 'session.output_transcript.completed', item_id: 'out_2', response_id: 'resp_d', transcript: 'こんにちは' });
    emitEvent(channel, { type: 'session.output_transcript.completed', item_id: 'out_2', response_id: 'resp_d', transcript: 'こんにちは' });
    emitEvent(channel, { type: 'response.done', response: { id: 'resp_d' } });
    expect(onTranscript.mock.calls.filter((call) => call[0] === 'assistant')).toEqual([['assistant', 'こんにちは']]);
  });

  it('処理待ちの古い委譲は既存AIへ送らず、新しい委譲を先に処理する', async () => {
    const { session, channel } = setup();
    let releaseFirst: (answer: string) => void = () => undefined;
    const onConsult = jest.fn((query: string) => (query === '一問目'
      ? new Promise<string>((resolve) => { releaseFirst = resolve; })
      : Promise.resolve('三問目の回答')));
    session.attach({ onTranscript: jest.fn(), onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_1', transcript: '一問目' });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_1' } });
    await flush();
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_2', transcript: '二問目' });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_2' } });
    emitEvent(channel, { type: 'session.input_transcript.completed', item_id: 'in_3', transcript: '三問目' });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'del_3' } });
    releaseFirst('一問目の回答');
    await flush();
    await flush();
    expect(onConsult.mock.calls.map((call) => call[0])).toEqual(['一問目', '三問目']);
    expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('"delegation_id":"del_2"'));
    expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('"delegation_id":"del_3"'));
  });
});

describe('実APIで観測した文字起こし（差分のみ・確定イベントなし）', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const emitEvent = (channel: { onmessage: ((e: { data: unknown }) => void) | null }, payload: object) => {
    channel.onmessage?.({ data: JSON.stringify(payload) });
  };
  const delta = (text: string, start: number, end: number) => ({ type: 'session.input_transcript.delta', start_ms: start, end_ms: end, delta: text });

  it('音声の空白で発話を区切り、委譲の質問は直近の発話だけにする（過去の発話を混ぜない）', async () => {
    const { session, channel } = setup();
    const onTranscript = jest.fn();
    const onConsult = jest.fn(async () => '回答');
    session.attach({ onTranscript, onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, delta('今期の', 0, 600));
    emitEvent(channel, delta('売上は', 650, 1300));
    emitEvent(channel, delta('去年は', 4000, 4600));
    emitEvent(channel, { type: 'session.delegation.created', offset_ms: 5000, delegation: { id: 'item_1', type: 'delegation', target: 'client' } });
    await flush();
    expect(onTranscript).toHaveBeenCalledWith('user', '今期の売上は');
    expect(onTranscript).toHaveBeenCalledWith('user', '去年は');
    expect(onConsult).toHaveBeenCalledTimes(1);
    expect(onConsult).toHaveBeenCalledWith('去年は');
  });

  it('同じ発話に対する再委譲では既存AIを呼び直さず、結果を共有して応答する', async () => {
    const { session, channel } = setup();
    const onConsult = jest.fn(async () => '売上は増加しています。');
    session.attach({ onTranscript: jest.fn(), onConsult, getHistory: () => [] });
    await session.start(TARGET);
    channel.readyState = 'open';
    emitEvent(channel, delta('今期の売上は', 0, 1200));
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'item_1' } });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'item_2' } });
    emitEvent(channel, { type: 'session.delegation.created', delegation: { id: 'item_3' } });
    await flush();
    await flush();
    expect(onConsult).toHaveBeenCalledTimes(1);
    expect(channel.send.mock.calls.filter((call) => String(call[0]).includes('session.commentary.append'))).toHaveLength(3);
  });
});

describe('端末の生存確認（ハートビート）', () => {
  it('sends a heartbeat for the reservation while the session is active, and not after it stops', async () => {
    const { session, deps } = setup();
    const heartbeat = jest.fn();
    (deps as unknown as { heartbeat: jest.Mock }).heartbeat = heartbeat;
    await session.start(TARGET);
    const scheduled = (deps.setTimer as jest.Mock).mock.calls.find(([, ms]) => ms === 45_000);
    expect(scheduled).toBeDefined();
    scheduled![0]();
    expect(heartbeat).toHaveBeenCalledWith({ accessToken: 'tok', reservationId: 'res-1' });
    await session.stop();
    scheduled![0]();
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });
});

describe('別タブ移動と利用時間', () => {
  it('別のタブに移動しても音声対話は止めず、マイク使用中の表示を出す', async () => {
    const { session, env } = setup();
    session.installEnvironmentListeners();
    await session.start(TARGET);
    env.current?.onHidden();
    expect(session.isActive()).toBe(true);
    expect(session.getSnapshot().notice).toContain('マイク');
    env.current?.onVisible();
    expect(session.getSnapshot().notice).toBeNull();
  });

  it('サーバーが許可した時間（残り時間で短くなる場合を含む）で終了する', async () => {
    const { session, deps } = setup({ postBody: { sdp: 'answer', reservationId: 'res-1', maxSeconds: 900 } });
    await session.start(TARGET);
    expect(deps.setTimer).toHaveBeenCalledWith(expect.any(Function), 900_000);
  });
});

describe('読み上げ用の要約', () => {
  it('uses a fallback when the consult produced no answer', () => {
    expect(spokenSummary(null)).toBe('相談を処理できませんでした。画面の表示をご確認ください。');
  });

  it('keeps short answers as they are', () => {
    expect(spokenSummary('短い回答です。')).toBe('短い回答です。');
  });

  it('cuts long answers at a sentence boundary and points to the screen', () => {
    const long = '売上は前年比で増加しています。'.repeat(20);
    const spoken = spokenSummary(long);
    expect(spoken.length).toBeLessThanOrEqual(260);
    expect(spoken.endsWith('詳しくは画面の回答をご覧ください。')).toBe(true);
  });
});

describe('停止時の順番', () => {
  it('ends the OpenAI session through the server before the browser sends session.close', async () => {
    const order: string[] = [];
    const { session, channel, deps } = setup();
    (deps.releaseReservation as jest.Mock).mockImplementation(async () => { order.push('server-release'); });
    channel.send.mockImplementation((data: string) => { order.push(JSON.parse(data).type); });
    await session.start(TARGET);
    channel.readyState = 'open';
    const stopped = session.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    channel.onmessage?.({ data: JSON.stringify({ type: 'session.closed' }) });
    await stopped;
    expect(order).toEqual(['server-release', 'session.close']);
  });
});
