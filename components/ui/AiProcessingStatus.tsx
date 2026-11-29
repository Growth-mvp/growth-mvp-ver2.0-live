'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { latestStalledWithPrefix, useAiProcessingStore } from '@/store/aiProcessingStore';

type Props = {
  label: string | null;
  startedAt: number | null;
};

/* 処理中の表示。実際の進み具合は示さず（架空の進捗率を出さない）、処理内容と経過時間だけを示す */
export default function AiProcessingStatus({ label, startedAt }: Props) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (!label || startedAt === null) return null;

  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const note =
    elapsed >= 60
      ? '引き続き応答を待っています。完了まで時間がかかることがあります。画面を閉じずにお待ちください。'
      : elapsed >= 30
        ? '通常より時間がかかっています。画面を閉じずにお待ちください。'
        : null;

  return (
    <div role="status" aria-live="polite" className="rounded-xl border border-[#0071E3]/20 bg-accent-soft px-4 py-3 text-sm text-accent-ink">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-[#0071E3] border-t-transparent motion-reduce:animate-none"
        />
        <span className="font-medium">{label}</span>
        {elapsed >= 10 && <span className="ml-auto text-xs tabular-nums">{elapsed}秒経過</span>}
      </div>
      <div aria-hidden="true" className="mt-2 h-1 overflow-hidden rounded-full bg-[#0071E3]/15">
        <div className="ai-process-bar h-full w-1/3 rounded-full bg-[#0071E3]" />
      </div>
      {note && <p className="mt-2 text-xs">{note}</p>}
    </div>
  );
}

/* 応答を確認できなかった処理の案内。完了とは扱わず、結果の確認を促す。閉じるまで残す */
export function AiStalledNotice({ prefix = '' }: { prefix?: string }) {
  const notice = useAiProcessingStore((s) => latestStalledWithPrefix(s.stalled, prefix));
  const dismiss = useAiProcessingStore((s) => s.dismissStalled);
  if (!notice) return null;
  return (
    <div role="alert" className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="flex-1">
        「{notice.label}」の応答を確認できません（5分以上経過）。処理が続いている可能性があるため、完了とはみなしていません。画面を再読み込みして、結果を確認してください。
      </p>
      <button type="button" onClick={() => dismiss(notice.id)} className="shrink-0 rounded-full border border-amber-400 bg-white px-3 py-1 text-xs font-medium">
        閉じる
      </button>
    </div>
  );
}

/* 処理中の表示は、スクロール領域の外側の上部に重ねて固定する（下にスクロールしても見え続ける）。処理中だけ出し、終わったら消す。
 * belowMobileHeader: モバイルの固定ヘッダーの下に置く（xl未満で表示される）
 * style: スクロール領域と同じ左右の余白（左サイドバー・右パネルに重ねないため） */
export function AiProcessingDock({ belowMobileHeader, style }: { belowMobileHeader: boolean; style?: CSSProperties }) {
  const task = useAiProcessingStore((s) => (s.tasks.length > 0 ? s.tasks[s.tasks.length - 1] : null));
  if (!task) return null;
  return (
    <div
      style={style}
      className={[
        'absolute inset-x-0 z-30 px-3 pt-3 sm:px-4 md:px-6 pointer-events-none',
        belowMobileHeader ? 'top-[4.25rem] xl:top-0' : 'top-0',
      ].join(' ')}
    >
      <div className="pointer-events-auto">
        <AiProcessingStatus label={task.label} startedAt={task.startedAt} />
      </div>
    </div>
  );
}

/* 画面の処理箇所に置く。処理中の表示はメインの固定表示（AiProcessingDock）に任せ、ここでは接頭辞の処理の応答確認の案内だけを出す */
export function AiProcessingBar({ prefix }: { prefix: string }) {
  return <AiStalledNotice prefix={prefix} />;
}
