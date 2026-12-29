'use client';

import { useEffect, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { useVoiceConversation } from '@/hooks/useVoiceConversation';
import { getRecognitionCtor } from '@/lib/voice/browserSpeech';
import { CEO_CHAT_END_EVENT } from '@/store/ceoChatStore';
import { useSelectedProjectStore, type MeetingCapture } from '@/lib/stage5/selectedProjectStore';

export function MeetingComposer({ capture, voiceEnabled }: { capture: MeetingCapture; voiceEnabled: boolean }) {
  const [input, setInput] = useState('');
  const [notice, setNotice] = useState('');
  const [voiceSupported, setVoiceSupported] = useState(false);

  function record(text: string) {
    if (useSelectedProjectStore.getState().meetingCapture !== capture || !text.trim()) return false;
    const recorded = capture.note(text);
    setNotice(recorded ? '会議メモに追記しました。' : '追記できませんでした。会議メモの文字数を確認してください。');
    return recorded;
  }

  const voice = useVoiceConversation(async (text) => {
    if (!record(text) && useSelectedProjectStore.getState().meetingCapture === capture) {
      setInput((old) => [old, text].filter(Boolean).join('\n'));
    }
    return null;
  });

  useEffect(() => {
    setVoiceSupported(getRecognitionCtor() !== null);
    const stop = () => voice.stop();
    window.addEventListener(CEO_CHAT_END_EVENT, stop);
    return () => window.removeEventListener(CEO_CHAT_END_EVENT, stop);
  }, [voice.stop]);

  function submit() {
    if (record(input)) setInput('');
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between">
      <div className="px-5 py-4">
        <h2 className="font-semibold text-bluegray-deep">ミーティングモード</h2>
        <p className="mt-2 text-sm leading-6 text-zinc-700">
          話し合った内容を、音声または文字で伝えてください。会議メモに記録していきます。
        </p>
      </div>
      <form className="space-y-2 border-t px-5 py-3" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {(voice.notice || notice) && <p role="status" className="text-xs text-zinc-700">{voice.notice || notice}</p>}
        <textarea aria-label="会議メモへの追記" placeholder="話し合った内容を入力" rows={3}
          className="w-full rounded-lg border border-zinc-200 bg-white p-3 text-sm leading-6"
          value={input} onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            submit();
          }} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {voiceEnabled && voiceSupported && (
            voice.status === 'listening'
              ? <button type="button" className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm" onClick={() => voice.stop()}>
                  <Square size={14} aria-hidden /> 音声入力を停止
                </button>
              : <button type="button" className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm" onClick={() => { setNotice(''); voice.startOnce(); }}>
                  <Mic size={16} aria-hidden /> 音声で入力
                </button>
          )}
          <button type="submit" className="rounded-lg bg-accent-action px-3 py-2 text-sm text-white disabled:opacity-50" disabled={!input.trim()}>会議メモに追記</button>
        </div>
      </form>
    </div>
  );
}
