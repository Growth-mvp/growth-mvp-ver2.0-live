'use client';

import { useEffect, useRef, useState } from 'react';
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';
import { supabase } from '@/utils/supabase/client';
import { applyPolicy, policyKeys } from '@/lib/autofill/management';
import { runAiProcess } from '@/store/aiProcessingStore';

export default function MissingInputs() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  const companyId = useStrategyStore((s) => s.companyId);
  const strategyId = useStrategyStore((s) => s.strategyId);
  const missing = useStrategyStore((s) => policyKeys.filter((k) => !s[k]?.trim()).length);
  useEffect(() => {
    setMessage('');
    setBusy(false);
    return () => task.current?.abort();
  }, [companyId, strategyId]);
  async function propose() {
    const before = useStrategyStore.getState();
    if (before.dirty) {
      setMessage('保存が終わってから再実行してください。');
      return;
    }
    const controller = (task.current = new AbortController());
    const { signal } = controller;
    setBusy(true);
    setMessage('');
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session || signal.aborted) return;
      const response = await runAiProcess(
        { kind: 'stage1.autofill', label: '経営理念・強みと弱みの原案を作成しています…' },
        () =>
          fetch('/api/stage2/input-proposal', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({ companyId, strategyId, revision: before.revision }),
          }),
        (r) => !r.ok,
      );
      if (!response.ok) throw Error();
      const { proposal } = await response.json();
      const now = useStrategyStore.getState();
      if (
        signal.aborted ||
        !useUserStore.getState().isAdmin ||
        before.version !== now.version ||
        now.dirty ||
        now.companyId !== companyId ||
        now.strategyId !== strategyId ||
        now.revision !== before.revision
      )
        throw Error();
      const filled = applyPolicy(now, {
        entries: policyKeys
          .filter((k) => typeof proposal[k] === 'string')
          .map((key) => ({
            key,
            text: proposal[key],
            source: '登録済みの企業情報・事業情報・財務実績',
            kind: 'AI提案',
          })),
        targets: [],
      });
      setMessage(filled ? '未入力欄に原案を入れました。内容を確認して編集できます。' : '補完できる項目はありません。');
    } catch {
      if (!signal.aborted) setMessage('原案を反映できませんでした。保存状況を確認して再実行してください。');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {missing > 0 && (
        <button type="button" disabled={busy} className="rounded-lg border bg-white px-3 py-2" onClick={propose}>
          {busy ? '原案を作成中…' : '未入力の理念・MVV・強み・弱みをAIで補う'}
        </button>
      )}
      <span role="status">{message}</span>
    </div>
  );
}
