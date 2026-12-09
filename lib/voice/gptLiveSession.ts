/* GPT-Live の音声セッション（React の外で持つ）。画面のマウント・アンマウントでは止めず、
 * 企業・利用者・認証・画面の変化を reconcile と認証の購読で判定して終了する。 */
import { keepsLiveOnPathChange } from '@/lib/voice/conversationScope';

export type GptLiveStatus = 'off' | 'connecting' | 'listening' | 'speaking' | 'processing' | 'error';

export type GptLiveSnapshot = { status: GptLiveStatus; notice: string | null };

export type LiveHistoryItem = { role: 'user' | 'assistant'; content: string };

export type LiveHandlers = {
  onTranscript: (role: 'user' | 'assistant', text: string) => void;
  onConsult: (text: string) => Promise<string | null>;
  getHistory: () => LiveHistoryItem[];
};

export type LiveTarget = {
  companyId: string | null;
  strategyId: string | null;
  userId: string | null;
  pathname: string | null;
};

export type LiveSessionInfo = { accessToken: string; userId: string };

export type GptLiveDeps = {
  getSession: () => Promise<LiveSessionInfo | null>;
  getMicrophone: () => Promise<MediaStream>;
  createConnection: () => RTCPeerConnection;
  createAudioElement: () => HTMLAudioElement;
  postSession: (input: { accessToken: string; body: Record<string, unknown>; signal: AbortSignal }) => Promise<Response>;
  releaseReservation: (input: { accessToken: string; reservationId: string }) => Promise<void> | void;
  newId: () => string;
  setTimer: (callback: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  now: () => number;
  logError: (error: unknown) => void;
  subscribeEnvironment: (handlers: {
    onHidden: () => void;
    onPageHide: () => void;
    onAuthChange: (event: string, userId: string | null) => void;
  }) => () => void;
};

const MAX_SESSION_MS = 30 * 60 * 1000;
const IDLE_SESSION_MS = 2 * 60 * 1000;
const SESSION_WARNING_MS = 60 * 1000;
const START_TIMEOUT_MS = 15_000;
const RELEASE_WAIT_MS = 12_000;

export const LIVE_DENY_MESSAGES: Record<string, string> = {
  concurrency_user: '別の画面で音声対話が開いています。そちらを終了してから、もう一度お試しください。',
  concurrency_company: '同じ企業の音声対話が上限に達しています。しばらくしてから、もう一度お試しください。',
  quota_user: '今月の音声対話の利用上限に達しました。',
  quota_company: '今月の企業の音声対話の利用上限に達しました。',
  duplicate: '同じ開始要求が重複したため、音声対話を開始しませんでした。もう一度お試しください。',
  forbidden: 'この企業で音声対話を利用する権限がありません。',
  unavailable: '音声対話は現在利用できません。',
  voice_unavailable: '音声対話は現在利用できません。',
};

const DEFAULT_START_ERROR = '音声対話を開始できませんでした。マイクの許可と接続設定を確認してください。';

type LiveEvent = { type?: string; [key: string]: unknown };

const SPOKEN_LIMIT = 240;

/* session.commentary.append の content は 500 トークン以内。読み上げ用に要点だけを渡し、全文は画面の回答に残る。 */
export function spokenSummary(answer: string | null): string {
  if (!answer?.trim()) return '相談を処理できませんでした。画面の表示をご確認ください。';
  const text = answer.replace(/\s+/g, ' ').trim();
  if (text.length <= SPOKEN_LIMIT) return text;
  const cut = text.slice(0, SPOKEN_LIMIT);
  const sentenceEnd = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('．'));
  return `${sentenceEnd > 60 ? cut.slice(0, sentenceEnd + 1) : cut}。詳しくは画面の回答をご覧ください。`;
}

export function createGptLiveSession(deps: GptLiveDeps) {
  let snapshot: GptLiveSnapshot = { status: 'off', notice: null };
  const listeners = new Set<() => void>();
  const handlerStack: LiveHandlers[] = [];

  let active = false;
  let generation = 0;
  let started: { companyId: string; strategyId: string; userId: string | null } | null = null;
  let lastPathname: string | null = null;
  let pc: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let stream: MediaStream | null = null;
  let audio: HTMLAudioElement | null = null;
  let timers: number[] = [];
  let idleTimer: number | null = null;
  let lastActivity = 0;
  let reservationId: string | null = null;
  let accessToken: string | null = null;
  let requestAbort: AbortController | null = null;
  let closing: Promise<void> | null = null;
  let closedConfirmation: (() => void) | null = null;
  let unsubscribeEnvironment: (() => void) | null = null;
  let recentUserTurns: string[] = [];
  let pendingUser = '';
  let pendingAssistant = '';

  function emit(patch: Partial<GptLiveSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  }

  function currentHandlers(): LiveHandlers | null {
    return handlerStack[handlerStack.length - 1] ?? null;
  }

  async function releaseReservation(): Promise<void> {
    const id = reservationId;
    const token = accessToken;
    reservationId = null;
    if (id && token) await deps.releaseReservation({ accessToken: token, reservationId: id });
  }

  function clearTimers() {
    timers.forEach((timer) => deps.clearTimer(timer));
    timers = [];
    if (idleTimer !== null) deps.clearTimer(idleTimer);
    idleTimer = null;
  }

  function send(event: Record<string, unknown>) {
    if (channel?.readyState === 'open') channel.send(JSON.stringify(event));
  }

  async function stop(message?: string): Promise<void> {
    if (closing) return closing;
    active = false;
    generation += 1;
    requestAbort?.abort();
    requestAbort = null;
    clearTimers();
    /* サーバーが先にセッションを終了して精算する（ブラウザの session.close が先だと、サイドバンドで終了を確認できない） */
    await Promise.race([
      releaseReservation(),
      new Promise<void>((resolve) => { deps.setTimer(resolve, RELEASE_WAIT_MS); }),
    ]);
    const dataChannel = channel;
    if (dataChannel?.readyState === 'open') {
      const confirmation = new Promise<void>((resolve) => { closedConfirmation = resolve; });
      dataChannel.send(JSON.stringify({ type: 'session.close' }));
      closing = Promise.race([
        confirmation,
        new Promise<void>((resolve) => { deps.setTimer(resolve, 1500); }),
      ]).then(() => undefined);
      await closing;
      closedConfirmation = null;
    }
    channel?.close();
    channel = null;
    pc?.getSenders().forEach((sender) => sender.track?.stop());
    pc?.close();
    pc = null;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    if (audio) {
      audio.pause();
      audio.srcObject = null;
      audio.remove();
      audio = null;
    }
    started = null;
    emit({ status: 'off', notice: message ?? null });
    closing = null;
  }

  function armIdleTimer() {
    if (idleTimer !== null) deps.clearTimer(idleTimer);
    idleTimer = deps.setTimer(() => {
      if (active && deps.now() - lastActivity >= IDLE_SESSION_MS) void stop();
    }, IDLE_SESSION_MS);
  }

  async function onData(raw: string) {
    let event: LiveEvent;
    try { event = JSON.parse(raw) as LiveEvent; } catch { return; }
    if (typeof event.type !== 'string') return;
    if (event.type.includes('input_transcript')) {
      if (typeof event.delta === 'string') {
        pendingUser += event.delta;
      } else if (typeof event.transcript === 'string' && event.transcript.trim()) {
        const finalText = event.transcript.trim();
        pendingUser = '';
        recentUserTurns = [...recentUserTurns, finalText].slice(-5);
        currentHandlers()?.onTranscript('user', finalText);
      }
      lastActivity = deps.now();
      armIdleTimer();
    }
    if (event.type.includes('output_transcript')) {
      if (typeof event.delta === 'string') {
        pendingAssistant += event.delta;
        emit({ status: 'speaking' });
      } else if (typeof event.transcript === 'string' && event.transcript.trim()) {
        pendingAssistant = '';
        currentHandlers()?.onTranscript('assistant', event.transcript.trim());
      }
      lastActivity = deps.now();
      armIdleTimer();
    }
    if (event.type === 'session.started') emit({ status: 'listening' });
    if (event.type === 'session.closed') closedConfirmation?.();
    if (event.type === 'response.created') emit({ status: 'processing' });
    if (event.type === 'response.done' || event.type === 'response.completed') emit({ status: 'listening' });
    if (event.type === 'error') {
      void stop('音声対話でエラーが発生しました。接続を終了しました。');
      return;
    }
    if (event.type === 'session.delegation.created') await handleDelegation(event);
  }

  /* クライアント委譲: GPT-Live は依頼内容を伝えず delegation.id だけを送るため、直近の利用者の発話から質問を作る。 */
  async function handleDelegation(event: LiveEvent) {
    const delegationId = (event.delegation as { id?: string } | undefined)?.id;
    if (!delegationId) return;
    const query = [...recentUserTurns, pendingUser.trim()].filter(Boolean).slice(-3).join('\n').trim();
    const answer = query ? await currentHandlers()?.onConsult(query) ?? null : null;
    send({
      type: 'session.commentary.append',
      event_id: deps.newId(),
      delegation_id: delegationId,
      content: spokenSummary(answer),
    });
  }

  async function start(target: { companyId: string | null; strategyId: string | null }): Promise<void> {
    if (active || !target.companyId || !target.strategyId) return;
    active = true;
    started = { companyId: target.companyId, strategyId: target.strategyId, userId: null };
    recentUserTurns = [];
    pendingUser = '';
    pendingAssistant = '';
    const gen = ++generation;
    emit({ notice: null, status: 'connecting' });
    try {
      const microphone = await deps.getMicrophone();
      if (generation !== gen) {
        microphone.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = microphone;
      const connection = deps.createConnection();
      pc = connection;
      microphone.getAudioTracks().forEach((track) => connection.addTrack(track, microphone));
      const element = deps.createAudioElement();
      audio = element;
      connection.ontrack = (event) => { element.srcObject = event.streams[0]; };
      const dataChannel = connection.createDataChannel('oai-events');
      channel = dataChannel;
      dataChannel.onmessage = (event) => { void onData(String(event.data)); };
      dataChannel.onopen = () => emit({ status: 'listening' });
      dataChannel.onerror = () => { void stop('音声データの接続に失敗しました。'); };
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      if (generation !== gen) return;
      const session = await deps.getSession();
      if (generation !== gen) return;
      if (!session) throw new Error('authentication_required');
      accessToken = session.accessToken;
      if (started) started.userId = session.userId;
      const abort = new AbortController();
      requestAbort = abort;
      const requestTimer = deps.setTimer(() => abort.abort(), START_TIMEOUT_MS);
      const answer = await deps.postSession({
        accessToken: session.accessToken,
        signal: abort.signal,
        body: {
          companyId: target.companyId,
          strategyId: target.strategyId,
          requestId: deps.newId(),
          sdp: offer.sdp,
          history: currentHandlers()?.getHistory().slice(-9) ?? [],
        },
      }).finally(() => deps.clearTimer(requestTimer));
      if (generation !== gen) return;
      if (!answer.ok) {
        const body = await answer.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'live_session_failed');
      }
      const payload = await answer.json() as { sdp?: string; reservationId?: string };
      if (payload.reservationId) reservationId = payload.reservationId;
      if (generation !== gen) {
        void releaseReservation();
        return;
      }
      if (!payload.sdp) throw new Error('live_answer_missing');
      await connection.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
      if (generation !== gen) {
        void releaseReservation();
        return;
      }
      requestAbort = null;
      lastActivity = deps.now();
      armIdleTimer();
      timers.push(deps.setTimer(() => { void stop('30分の利用上限に達したため音声対話を終了しました。'); }, MAX_SESSION_MS));
      timers.push(deps.setTimer(() => { if (active) emit({ notice: '音声対話は残り1分で終了します。' }); }, MAX_SESSION_MS - SESSION_WARNING_MS));
      connection.onconnectionstatechange = () => {
        if (['failed', 'disconnected', 'closed'].includes(connection.connectionState)) {
          void stop('通信が切断されたため音声対話を終了しました。');
        }
      };
    } catch (error) {
      if (generation !== gen) return;
      deps.logError(error);
      const reason = error instanceof Error ? error.message : '';
      await stop(LIVE_DENY_MESSAGES[reason] ?? DEFAULT_START_ERROR);
      emit({ status: 'error' });
    }
  }

  /** 企業・戦略・利用者・画面が変わったら、音声対話を終了する（画面の再マウントには影響されない）。 */
  function reconcile(target: LiveTarget) {
    const previousPathname = lastPathname;
    lastPathname = target.pathname;
    if (!active || !started) return;
    if (target.companyId !== started.companyId || target.strategyId !== started.strategyId) {
      void stop();
      return;
    }
    if (started.userId && target.userId !== started.userId) {
      void stop();
      return;
    }
    if (previousPathname !== null && previousPathname !== target.pathname && !keepsLiveOnPathChange(previousPathname, target.pathname)) {
      void stop();
    }
  }

  function attach(handlers: LiveHandlers): () => void {
    handlerStack.push(handlers);
    return () => {
      const index = handlerStack.indexOf(handlers);
      if (index >= 0) handlerStack.splice(index, 1);
    };
  }

  /** 画面を閉じる・非表示にする・認証が変わるときの終了を登録する（一度だけ）。 */
  function installEnvironmentListeners(): () => void {
    if (unsubscribeEnvironment) return unsubscribeEnvironment;
    unsubscribeEnvironment = deps.subscribeEnvironment({
      onHidden: () => { if (active) void stop('画面が非表示になったため音声対話を終了しました。'); },
      onPageHide: () => { void stop(); },
      onAuthChange: (event, userId) => {
        if (!active) return;
        if (event === 'SIGNED_OUT' || (started?.userId && userId !== started.userId)) {
          void stop('認証が変わったため音声対話を終了しました。');
        }
      },
    });
    return () => {
      unsubscribeEnvironment?.();
      unsubscribeEnvironment = null;
    };
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: (): GptLiveSnapshot => snapshot,
    attach,
    start,
    stop,
    reconcile,
    installEnvironmentListeners,
    isActive: () => active,
  };
}

export type GptLiveSession = ReturnType<typeof createGptLiveSession>;
