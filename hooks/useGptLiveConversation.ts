'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { gptLiveSession } from '@/lib/voice/gptLiveSessionStore';
import type { GptLiveStatus, LiveHistoryItem } from '@/lib/voice/gptLiveSession';

export type { GptLiveStatus };

/* 音声セッションは画面の表示と切り離して動く。このフックは状態を購読し、開始・停止を中継するだけで、
 * アンマウントでは音声を止めない（終了は GptLiveLifecycle と音声セッション側が判定する）。 */
export function useGptLiveConversation(args: {
  companyId: string | null;
  strategyId: string | null;
  onTranscript: (role: 'user' | 'assistant', text: string) => void;
  onConsult: (text: string) => Promise<string | null>;
  getHistory: () => LiveHistoryItem[];
}) {
  const snapshot = useSyncExternalStore(gptLiveSession.subscribe, gptLiveSession.getSnapshot, gptLiveSession.getSnapshot);
  const argsRef = useRef(args);
  argsRef.current = args;

  useEffect(() => gptLiveSession.attach({
    onTranscript: (role, text) => argsRef.current.onTranscript(role, text),
    onConsult: (text) => argsRef.current.onConsult(text),
    getHistory: () => argsRef.current.getHistory(),
  }), []);

  const { companyId, strategyId } = args;
  const start = useCallback(() => gptLiveSession.start({ companyId, strategyId }), [companyId, strategyId]);
  const stop = useCallback((message?: string) => gptLiveSession.stop(message), []);

  return { status: snapshot.status, notice: snapshot.notice, start, stop };
}
