'use client';
import React, { useEffect, useState } from 'react';
import { supabase } from '@/utils/supabase/client';
import { useStrategyStore } from '@/store/strategyStore';
import type { LogEditCommand } from '@/lib/aiOperations/stage5LogEdit';
type Props = { command: LogEditCommand; companyId: string; strategyId: string; onDone: (message: string) => void };
export default function CEOChatLogEditCard(props: Props) {
  const [preview, setPreview] = useState<{ before: string; beforeText: string; afterText: string; feedback: boolean } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function request(save: boolean) {
    const current = useStrategyStore.getState();
    if (current.companyId !== props.companyId || current.strategyId !== props.strategyId || current.dirty) throw new Error('会社・戦略または未保存の変更を確認してください。反映していません。');
    const token = (await supabase.auth.getSession()).data.session?.access_token;
    const response = await fetch('/api/stage5/ai-log-edit', { method: save ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` }, body: JSON.stringify({ companyId: props.companyId, strategyId: props.strategyId, ...props.command, ...(save ? { before: preview?.before } : {}) }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error === 'target_changed' ? '対象の記録が変わりました。もう一度指示してください。' : '権限・対象を確認できないか、処理に失敗しました。保存完了は確認できません。');
    return result;
  }
  useEffect(() => { let active = true; void request(false).then((r) => { if (active) setPreview(r); }).catch((e) => { if (active) setError(e.message); }); return () => { active = false; }; }, []);
  async function approve() {
    if (!preview) return;
    setBusy(true); setError('');
    try { await request(true); window.dispatchEvent(new Event('growth:stage5-log-updated')); props.onDone('承認した履歴本文を保存しました。'); }
    catch (e) { setError(e instanceof Error ? e.message : '保存結果を確認できませんでした。'); }
    finally { setBusy(false); }
  }
  return <div className="rounded-lg border border-zinc-300 p-3 text-sm">
    <p className="font-semibold">{preview?.feedback ? '管理者フィードバック' : '自分の履歴'}の変更案</p>
    {preview && <><p className="whitespace-pre-wrap">変更前：{preview.beforeText}</p><p className="whitespace-pre-wrap">変更後：{preview.afterText}</p></>}
    {error && <p role="status">{error}</p>}
    <button type="button" disabled={busy || !preview} onClick={() => void approve()}>承認して保存</button>{' '}
    <button type="button" disabled={busy} onClick={() => props.onDone('履歴の変更を取り消しました。保存していません。')}>取り消す</button>
  </div>;
}
