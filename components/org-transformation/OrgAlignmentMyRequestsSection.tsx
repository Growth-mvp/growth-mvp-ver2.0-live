'use client';

import { useCallback, useEffect, useState } from 'react';
import { safeGetSession } from '@/utils/supabase/client';

type Message = { id: string; senderRole: string; body: string; createdAt: string };

type MyRequest = {
  id: string;
  summary: string | null;
  visibilityMode: string | null;
  requestedAt: string;
  status: string;
  statusLabel: string;
  hasUnreadReply: boolean;
  messages: Message[];
};

interface OrgAlignmentMyRequestsSectionProps {
  companyId: string | null;
  refreshKey?: number;
}

const visibilityLabel: Record<string, string> = {
  anonymous: '匿名で依頼',
  named: '氏名付きで依頼',
  manager_only: '管理者全員に共有',
};

export default function OrgAlignmentMyRequestsSection({ companyId, refreshKey = 0 }: OrgAlignmentMyRequestsSectionProps) {
  const [requests, setRequests] = useState<MyRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [followUps, setFollowUps] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);

  const getToken = async (): Promise<string | null> => {
    const { ok, data } = await safeGetSession();
    return ok && data?.session?.access_token ? data.session.access_token : null;
  };

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    setError('');
    try {
      const token = await getToken();
      if (!token) {
        setError('ログインセッションが無効です。');
        return;
      }
      const res = await fetch(`/api/org-alignment/requests/mine?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `API error: ${res.status}`);
      }
      const data = await res.json();
      setRequests(data.requests || []);
    } catch (err: any) {
      setError(err.message || '依頼の状況を取得できませんでした。');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const markRead = async (requestId: string) => {
    const token = await getToken();
    if (!token) return;
    await fetch(`/api/org-alignment/requests/${requestId}/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  };

  const toggle = async (item: MyRequest) => {
    if (expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    if (item.hasUnreadReply) {
      await markRead(item.id);
      await load();
    }
  };

  const sendFollowUp = async (requestId: string) => {
    const body = (followUps[requestId] ?? '').trim();
    if (!body) {
      setError('追加の確認内容を入力してください。');
      return;
    }
    setSendingId(requestId);
    setError('');
    try {
      const token = await getToken();
      if (!token) {
        setError('ログインセッションが無効です。');
        return;
      }
      const res = await fetch(`/api/org-alignment/requests/${requestId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `API error: ${res.status}`);
      }
      setFollowUps((prev) => ({ ...prev, [requestId]: '' }));
      await load();
    } catch (err: any) {
      setError(err.message || '送信できませんでした。入力は残しています。');
    } finally {
      setSendingId(null);
    }
  };

  const formatDateTime = (value: string) => {
    try {
      return new Intl.DateTimeFormat('ja-JP', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(value));
    } catch {
      return value;
    }
  };

  return (
    <section className="space-y-5">
      <div>
        <h2 className="mb-2 text-2xl font-bold text-slate-950">依頼の状況と返答</h2>
        <p className="text-slate-600">
          管理者に届けた依頼の対応状況と、管理者からの返答を確認できます。匿名の依頼でも、ここでは自分の依頼として表示されます。
        </p>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
      )}

      {loading && requests.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
          読み込み中...
        </div>
      ) : requests.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
          管理者に届けた依頼はまだありません
        </div>
      ) : (
        <div className="space-y-3">
          {requests.map((item) => {
            const isExpanded = expandedId === item.id;
            return (
              <div key={item.id} className="rounded-2xl border border-slate-200 bg-white shadow-sm">
                <button
                  type="button"
                  onClick={() => toggle(item)}
                  className="w-full p-4 text-left hover:bg-slate-50"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-700">{item.statusLabel}</span>
                    {item.hasUnreadReply && (
                      <span className="rounded-full bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white">
                        返答あり
                      </span>
                    )}
                    <span className="text-xs text-slate-500">
                      {visibilityLabel[item.visibilityMode || ''] || '依頼'} / {formatDateTime(item.requestedAt)}
                    </span>
                  </div>
                  <p className="mt-2 text-sm font-semibold text-slate-950">
                    {item.summary?.substring(0, 80) || '（送信内容なし）'}
                    {item.summary && item.summary.length > 80 ? '...' : ''}
                  </p>
                </button>

                {isExpanded && (
                  <div className="space-y-4 border-t border-slate-200 p-4">
                    {item.messages.length === 0 ? (
                      <p className="text-sm text-slate-500">まだ返答はありません。</p>
                    ) : (
                      <ul className="space-y-2">
                        {item.messages.map((message) => (
                          <li
                            key={message.id}
                            className={`rounded-lg p-3 text-sm ${
                              message.senderRole === 'admin' ? 'bg-blue-50' : 'bg-slate-100'
                            }`}
                          >
                            <p className="text-xs font-semibold text-slate-500">
                              {message.senderRole === 'admin' ? '管理者からの返答' : 'あなたの追加確認'} /{' '}
                              {formatDateTime(message.createdAt)}
                            </p>
                            <p className="mt-1 whitespace-pre-wrap text-slate-800">{message.body}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    {item.status !== 'resolved' && (
                      <div>
                        <p className="text-xs font-semibold text-slate-500">追加の確認を送る</p>
                        <textarea
                          value={followUps[item.id] || ''}
                          onChange={(e) => setFollowUps({ ...followUps, [item.id]: e.target.value })}
                          className="mt-2 w-full rounded-lg border border-slate-300 p-2 text-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          placeholder="管理者への追加の確認や補足を書いてください"
                          rows={3}
                        />
                        <button
                          type="button"
                          onClick={() => sendFollowUp(item.id)}
                          disabled={sendingId === item.id}
                          className="mt-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          送信する
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
