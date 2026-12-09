'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/utils/supabase/client';

export type GptLiveStatus = 'off' | 'connecting' | 'listening' | 'speaking' | 'processing' | 'error';

const MAX_SESSION_MS = 30 * 60 * 1000;
const IDLE_SESSION_MS = 2 * 60 * 1000;
const SESSION_WARNING_MS = 60 * 1000;

type LiveEvent = { type?: string; [key: string]: unknown };

const DENY_MESSAGES: Record<string, string> = {
  concurrency_user: '別の画面で音声対話が開いています。そちらを終了してから、もう一度お試しください。',
  concurrency_company: '同じ企業の音声対話が上限に達しています。しばらくしてから、もう一度お試しください。',
  quota_user: '今月の音声対話の利用上限に達しました。',
  quota_company: '今月の企業の音声対話の利用上限に達しました。',
  duplicate: '同じ開始要求が重複したため、音声対話を開始しませんでした。もう一度お試しください。',
  forbidden: 'この企業で音声対話を利用する権限がありません。',
  unavailable: '音声対話は現在利用できません。',
};

export function useGptLiveConversation(args: {
  companyId: string | null;
  strategyId: string | null;
  onTranscript: (role: 'user' | 'assistant', text: string) => void;
  onConsult: (text: string) => Promise<string | null>;
  getHistory: () => Array<{ role: 'user' | 'assistant'; content: string }>;
}) {
  const [status, setStatus] = useState<GptLiveStatus>('off');
  const [notice, setNotice] = useState<string | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const idleTimerRef = useRef<number | null>(null);
  const activeRef = useRef(false);
  const closedRef = useRef<(() => void) | null>(null);
  const closingRef = useRef<Promise<void> | null>(null);
  const generationRef = useRef(0);
  const startAbortRef = useRef<AbortController | null>(null);
  const lastActivityRef = useRef(0);
  const reservationRef = useRef<string | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  const activeIdsRef = useRef<{ companyId: string; strategyId: string } | null>(null);
  const idsRef = useRef({ companyId: args.companyId, strategyId: args.strategyId });
  const handlersRef = useRef(args);
  handlersRef.current = args;
  idsRef.current = { companyId: args.companyId, strategyId: args.strategyId };

  const send = (event: Record<string, unknown>) => {
    if (channelRef.current?.readyState === 'open') channelRef.current.send(JSON.stringify(event));
  };

  const releaseReservation = useCallback(() => {
    const reservationId = reservationRef.current;
    const accessToken = accessTokenRef.current;
    reservationRef.current = null;
    if (!reservationId || !accessToken) return;
    void fetch('/api/live/session/close', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ reservationId }),
    }).catch(() => undefined);
  }, []);

  const close = useCallback(async (message?: string) => {
    if (closingRef.current) return closingRef.current;
    activeRef.current = false;
    generationRef.current += 1;
    startAbortRef.current?.abort();
    startAbortRef.current = null;
    timersRef.current.forEach((timer) => window.clearTimeout(timer));
    timersRef.current = [];
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = null;
    releaseReservation();
    const channel = channelRef.current;
    if (channel?.readyState === 'open') {
      const confirmation = new Promise<void>((resolve) => { closedRef.current = resolve; });
      channel.send(JSON.stringify({ type: 'session.close' }));
      closingRef.current = Promise.race([
        confirmation,
        new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
      ]).then(() => undefined);
      await closingRef.current;
      closedRef.current = null;
    }
    channelRef.current?.close();
    channelRef.current = null;
    pcRef.current?.getSenders().forEach((sender) => sender.track?.stop());
    pcRef.current?.close();
    pcRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.srcObject = null;
      audioRef.current.remove();
      audioRef.current = null;
    }
    setStatus('off');
    if (message) setNotice(message);
    closingRef.current = null;
  }, [releaseReservation]);

  const armIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => {
      if (activeRef.current && Date.now() - lastActivityRef.current >= IDLE_SESSION_MS) {
        void close('しばらく会話がなかったため音声接続を終了しました。');
      }
    }, IDLE_SESSION_MS);
  }, [close]);

  const onData = useCallback(async (raw: string) => {
    let event: LiveEvent;
    try { event = JSON.parse(raw) as LiveEvent; } catch { return; }
    if (typeof event.type !== 'string') return;
    if (event.type.includes('input_transcript') && typeof event.transcript === 'string' && event.transcript.trim()) {
      handlersRef.current.onTranscript('user', event.transcript.trim());
      lastActivityRef.current = Date.now();
      armIdleTimer();
    }
    if (event.type.includes('output_transcript') && typeof event.transcript === 'string' && event.transcript.trim()) {
      handlersRef.current.onTranscript('assistant', event.transcript.trim());
      lastActivityRef.current = Date.now();
      armIdleTimer();
      setStatus('speaking');
    }
    if (event.type === 'session.started') setStatus('listening');
    if (event.type === 'session.closed') closedRef.current?.();
    if (event.type === 'response.created') setStatus('processing');
    if (event.type === 'response.done' || event.type === 'response.completed') setStatus('listening');
    if (event.type === 'error') {
      setNotice('音声対話でエラーが発生しました。接続を終了しました。');
      close();
      return;
    }
    if (event.type !== 'response.output_item.done') return;
    const item = event.item as { type?: string; name?: string; call_id?: string; arguments?: string } | undefined;
    if (item?.type !== 'function_call' || item.name !== 'consult_existing_ai' || !item.call_id) return;
    let query: string | undefined;
    try { query = (JSON.parse(item.arguments || '{}') as { query?: string }).query; } catch { /* invalid call */ }
    const answer = query?.trim() ? await handlersRef.current.onConsult(query.trim()) : null;
    send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: item.call_id, output: JSON.stringify({ answer: answer ?? '相談を処理できませんでした。' }) } });
    send({ type: 'response.create' });
  }, [armIdleTimer, close]);

  const start = useCallback(async () => {
    if (activeRef.current || !idsRef.current.companyId || !idsRef.current.strategyId) return;
    activeRef.current = true;
    activeIdsRef.current = { companyId: idsRef.current.companyId, strategyId: idsRef.current.strategyId };
    const generation = ++generationRef.current;
    setNotice(null);
    setStatus('connecting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (generationRef.current !== generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.setAttribute('aria-hidden', 'true');
      audioRef.current = audio;
      pc.ontrack = (event) => { audio.srcObject = event.streams[0]; };
      const channel = pc.createDataChannel('oai-events');
      channelRef.current = channel;
      channel.onmessage = (event) => { void onData(String(event.data)); };
      channel.onopen = () => setStatus('listening');
      channel.onerror = () => close('音声データの接続に失敗しました。');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (generationRef.current !== generation) return;
      const { data: sessionData } = await supabase.auth.getSession();
      if (generationRef.current !== generation) return;
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error('authentication_required');
      accessTokenRef.current = accessToken;
      userIdRef.current = sessionData.session?.user.id ?? null;
      const requestId = crypto.randomUUID();
      const controller = new AbortController();
      startAbortRef.current = controller;
      const requestTimer = window.setTimeout(() => controller.abort(), 15_000);
      const answer = await fetch('/api/live/session', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ companyId: idsRef.current.companyId, strategyId: idsRef.current.strategyId, requestId, sdp: offer.sdp, history: handlersRef.current.getHistory().slice(-9) }),
      }).finally(() => window.clearTimeout(requestTimer));
      if (generationRef.current !== generation) return;
      if (!answer.ok) {
        const body = await answer.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'live_session_failed');
      }
      const payload = await answer.json() as { sdp?: string; reservationId?: string };
      if (payload.reservationId) reservationRef.current = payload.reservationId;
      if (generationRef.current !== generation) {
        releaseReservation();
        return;
      }
      if (!payload.sdp) throw new Error('live_answer_missing');
      await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp });
      if (generationRef.current !== generation) {
        releaseReservation();
        return;
      }
      startAbortRef.current = null;
      lastActivityRef.current = Date.now();
      armIdleTimer();
      timersRef.current.push(window.setTimeout(() => close('30分の利用上限に達したため音声対話を終了しました。'), MAX_SESSION_MS));
      timersRef.current.push(window.setTimeout(() => { if (activeRef.current) setNotice('音声対話は残り1分で終了します。'); }, MAX_SESSION_MS - SESSION_WARNING_MS));
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') close('通信が切断されたため音声対話を終了しました。');
      };
    } catch (error) {
      if (generationRef.current !== generation) return;
      console.error('[gpt-live] connection failed', error);
      const reason = error instanceof Error ? error.message : '';
      close(DENY_MESSAGES[reason] ?? '音声対話を開始できませんでした。マイクの許可と接続設定を確認してください。');
      setStatus('error');
    }
  }, [armIdleTimer, close, onData, releaseReservation]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden && activeRef.current) close('画面が非表示になったため音声対話を終了しました。'); };
    const onPageHide = () => close();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => { document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('pagehide', onPageHide); close(); };
  }, [close]);

  useEffect(() => {
    const started = activeIdsRef.current;
    if (!activeRef.current || !started) return;
    if (args.companyId !== started.companyId || args.strategyId !== started.strategyId) {
      void close('企業または戦略が変わったため音声対話を終了しました。');
    }
  }, [args.companyId, args.strategyId, close]);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!activeRef.current) return;
      if (event === 'SIGNED_OUT' || session?.user.id !== userIdRef.current) {
        void close('認証が変わったため音声対話を終了しました。');
      }
    });
    return () => data.subscription.unsubscribe();
  }, [close]);

  return { status, notice, start, stop: close };
}
