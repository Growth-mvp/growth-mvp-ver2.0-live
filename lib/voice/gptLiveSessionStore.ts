'use client';

import { supabase } from '@/utils/supabase/client';
import { createGptLiveSession } from '@/lib/voice/gptLiveSession';

export const gptLiveSession = createGptLiveSession({
  getSession: async () => {
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session?.access_token) return null;
    return { accessToken: session.access_token, userId: session.user.id };
  },
  getMicrophone: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  createConnection: () => new RTCPeerConnection(),
  createAudioElement: () => {
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('aria-hidden', 'true');
    return audio;
  },
  postSession: ({ accessToken, body, signal }) => fetch('/api/live/session', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(body),
  }),
  heartbeat: ({ accessToken, reservationId }) => fetch('/api/live/session/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ reservationId }),
  }).then(() => undefined, () => undefined),
  releaseReservation: ({ accessToken, reservationId }) => fetch('/api/live/session/close', {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ reservationId }),
  }).then(() => undefined, () => undefined),
  newId: () => crypto.randomUUID(),
  setTimer: (callback, ms) => window.setTimeout(callback, ms),
  clearTimer: (id) => window.clearTimeout(id),
  now: () => Date.now(),
  logError: (error) => console.error(
    '[gpt-live] connection failed',
    error instanceof Error ? error.name : 'unknown',
  ),
  subscribeEnvironment: ({ onHidden, onVisible, onPageHide, onAuthChange }) => {
    const onVisibility = () => { if (document.hidden) onHidden(); else onVisible(); };
    const onPageHideEvent = () => onPageHide();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHideEvent);
    const { data } = supabase.auth.onAuthStateChange((event, session) => onAuthChange(event, session?.user.id ?? null));
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHideEvent);
      data.subscription.unsubscribe();
    };
  },
});
