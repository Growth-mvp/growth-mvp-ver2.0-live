// /app/admin/org-insights/page.tsx
'use client';

import { useState, useEffect } from 'react';
import AdminGuard from '@/app/admin/AdminGuard';
import { safeGetSession } from '@/utils/supabase/client';
import { useUserStore } from '@/store/userStore';
import { useStrategyStore } from '@/store/strategyStore';
import UnhandledAlignmentRequestsSection from '@/components/org-alignment/UnhandledAlignmentRequestsSection';
import TopicPublicationPanel from '@/components/org-alignment/TopicPublicationPanel';
import type { OrgAlignmentInsightRow, OrgInsightNextAction } from '@/types/org-alignment';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
  ScatterChart,
  Scatter,
} from 'recharts';

const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884D8'];

export default function OrgAlignmentAdminInsightsPage() {
  const userStore = useUserStore();
  const companyId = userStore.companyId;

  const strategyStore = useStrategyStore();
  const strategyId = strategyStore.strategyId ?? null;

  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<'requests' | 'topics'>('requests');
  const [requestForTopic, setRequestForTopic] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [insight, setInsight] = useState<OrgAlignmentInsightRow | null>(null);
  const [aiGenerationEnabled, setAiGenerationEnabled] = useState(false);
  const [error, setError] = useState<string>('');
  const [expandedInsight, setExpandedInsight] = useState<number | null>(null);
  const [sharingInsightIndex, setSharingInsightIndex] = useState<number | null>(null);
  const [sharedDrafts, setSharedDrafts] = useState<{ [key: number]: boolean }>({});

  // ===== 次アクション編集用の状態管理 =====
  const [editingNextActionsIndex, setEditingNextActionsIndex] = useState<number | null>(null);
  const [editingNextActionsDraft, setEditingNextActionsDraft] = useState<OrgInsightNextAction[] | null>(null);
  const [savingNextActionsIndex, setSavingNextActionsIndex] = useState<number | null>(null);

  // ===== 告知機能の状態管理 =====
  const [announcementDrafts, setAnnouncementDrafts] = useState<{ [key: string]: string }>({});
  const [publishingAnnouncementId, setPublishingAnnouncementId] = useState<string | null>(null);

  // ===== 初回データ取得 =====
  useEffect(() => {
    fetchLatestInsight();
  }, []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('section') === 'topics') {
      setSection('topics');
    }
  }, []);

  const fetchLatestInsight = async () => {
    setLoading(true);
    setError('');

    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError('ログインセッションが無効です。再ログインしてください。');
        setLoading(false);
        return;
      }

      const res = await fetch('/api/org-alignment/admin/insights', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `API error: ${res.status}`);
      }

      const resData = await res.json();
      setInsight(resData.insight || null);
      setAiGenerationEnabled(resData.generationEnabled === true);
    } catch (err: any) {
      console.error('fetchLatestInsight error:', err);
      setError(err.message || '集計結果の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  // ===== AI集計実行 =====
  const handleGenerate = async () => {
    setGenerating(true);
    setError('');

    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError('ログインセッションが無効です。再ログインしてください。');
        setGenerating(false);
        return;
      }

      const res = await fetch('/api/org-alignment/admin/insights/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          strategyId,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `API error: ${res.status}`);
      }

      // 再取得して最新データを表示
      await fetchLatestInsight();
      setExpandedInsight(null);
    } catch (err: any) {
      console.error('handleGenerate error:', err);
      setError(err.message || 'AI集計の実行に失敗しました。');
    } finally {
      setGenerating(false);
    }
  };

  // ===== 共有用下書き作成 =====
  const handleCreateSharedDraft = async (insightIndex: number) => {
    setSharingInsightIndex(insightIndex);
    setError('');

    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError('ログインセッションが無効です。再ログインしてください。');
        setSharingInsightIndex(null);
        return;
      }

      const res = await fetch('/api/org-alignment/admin/shared-topics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ insightIndex }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `API error: ${res.status}`);
      }

      // 下書き作成済みとしてマーク
      setSharedDrafts((prev) => ({
        ...prev,
        [insightIndex]: true,
      }));
    } catch (err: any) {
      console.error('handleCreateSharedDraft error:', err);
      setError(err.message || '共有用下書きの作成に失敗しました。');
    } finally {
      setSharingInsightIndex(null);
    }
  };

  // ===== 次アクション編集 =====
  const handleEditNextActions = (insightIndex: number) => {
    if (!insight) return;
    const actions = insight.insights[insightIndex]?.nextActions || [];
    setEditingNextActionsIndex(insightIndex);
    setEditingNextActionsDraft([...actions]);
  };

  const handleCancelEditNextActions = () => {
    setEditingNextActionsIndex(null);
    setEditingNextActionsDraft(null);
  };

  const handleAddNextAction = () => {
    if (!editingNextActionsDraft) return;
    const newAction: OrgInsightNextAction = {
      title: '',
      owner: '',
      dueDate: '',
      status: '未着手',
    };
    setEditingNextActionsDraft([...editingNextActionsDraft, newAction]);
  };

  const handleDeleteNextAction = (actionIndex: number) => {
    if (!editingNextActionsDraft) return;
    setEditingNextActionsDraft(
      editingNextActionsDraft.filter((_, i) => i !== actionIndex)
    );
  };

  const handleUpdateNextAction = (
    actionIndex: number,
    field: keyof OrgInsightNextAction,
    value: string
  ) => {
    if (!editingNextActionsDraft) return;
    const updated = [...editingNextActionsDraft];
    updated[actionIndex] = {
      ...updated[actionIndex],
      [field]: value,
    };
    setEditingNextActionsDraft(updated);
  };

  const handleSaveNextActions = async () => {
    if (
      editingNextActionsIndex === null ||
      !editingNextActionsDraft ||
      !insight
    ) {
      return;
    }

    setSavingNextActionsIndex(editingNextActionsIndex);
    setError('');

    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError('ログインセッションが無効です。再ログインしてください。');
        setSavingNextActionsIndex(null);
        return;
      }

      const res = await fetch(
        `/api/org-alignment/admin/insights/${insight.id}/actions`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionData.session.access_token}`,
          },
          body: JSON.stringify({
            insightIndex: editingNextActionsIndex,
            nextActions: editingNextActionsDraft,
          }),
        }
      );

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `API error: ${res.status}`);
      }

      // 画面上のinsightを更新
      if (insight) {
        const updatedInsights = insight.insights.map((ins, idx) =>
          idx === editingNextActionsIndex
            ? { ...ins, nextActions: editingNextActionsDraft }
            : ins
        );

        setInsight({
          ...insight,
          insights: updatedInsights,
        });
      }

      // 編集モードを終了
      setEditingNextActionsIndex(null);
      setEditingNextActionsDraft(null);
    } catch (err: any) {
      console.error('handleSaveNextActions error:', err);
      setError(err.message || '次アクションの保存に失敗しました。');
    } finally {
      setSavingNextActionsIndex(null);
    }
  };

  // ===== 告知公開 =====
  const handlePublishAnnouncement = async (insightIndex: number) => {
    if (!insight || !insight.insights) return;

    const targetInsight = insight.insights[insightIndex];
    if (!targetInsight) return;

    const stateKey = `${insight.id}-${insightIndex}`;
    const announcementText = announcementDrafts[stateKey] || '';

    if (!announcementText.trim()) {
      setError('告知文を入力してください。');
      return;
    }

    setPublishingAnnouncementId(stateKey);
    setError('');

    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError('ログインセッションが無効です。再ログインしてください。');
        setPublishingAnnouncementId(null);
        return;
      }

      // sharedTopicId が存在することを確認
      const sharedTopicId = targetInsight.sharedTopicId;
      if (!sharedTopicId) {
        throw new Error('共有トピックID が見つかりません。');
      }

      const res = await fetch(
        `/api/org-alignment/admin/shared-topics/${sharedTopicId}/announcement`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionData.session.access_token}`,
          },
          body: JSON.stringify({ announcementText }),
        }
      );

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `API error: ${res.status}`);
      }

      // 告知の入力欄をクリア
      setAnnouncementDrafts((prev) => {
        const updated = { ...prev };
        delete updated[stateKey];
        return updated;
      });

      // 成功メッセージ表示（簡易版）
      setError(''); // エラーメッセージをクリア
      alert('告知を公開しました。');
    } catch (err: any) {
      console.error('handlePublishAnnouncement error:', err);
      setError(err.message || '告知の公開に失敗しました。');
    } finally {
      setPublishingAnnouncementId(null);
    }
  };

  // ===== グラフデータ整形 =====
  const categoryChartData = insight
    ? Object.entries(insight.category_counts).map(([key, value]) => ({
        name: key,
        count: value,
      }))
    : [];

  const priorityChartData = insight
    ? [
        { name: 'Low', value: insight.priority_counts.low, color: '#00C49F' },
        { name: 'Medium', value: insight.priority_counts.medium, color: '#FFBB28' },
        { name: 'High', value: insight.priority_counts.high, color: '#FF8042' },
      ]
    : [];

  // 優先度ランキング
  const priorityRanking = insight
    ? [...insight.insights]
        .filter((ins) => ins.priorityScore !== undefined)
        .sort((a, b) => (b.priorityScore ?? 0) - (a.priorityScore ?? 0))
        .slice(0, 5)
    : [];

  // STAGE3/4反映候補数
  const stage3Candidates = insight
    ? insight.insights.filter((ins) => ins.strategyReflection?.stage3Status === '反映候補')
        .length
    : 0;
  const stage4Candidates = insight
    ? insight.insights.filter((ins) => ins.strategyReflection?.stage4Status === 'OKR化候補')
        .length
    : 0;

  return (
    <AdminGuard>
      <div className="min-h-screen bg-slate-50 px-6 py-8">
        <div className="mx-auto max-w-7xl space-y-8">
          {/* ===== ヘッダー ===== */}
          <header>
            <h1 className="text-3xl font-bold text-slate-950">
              組織論点ダッシュボード
            </h1>
            <p className="mt-2 text-slate-600">
              会社全体の「認識のズレ」を論点化し、意思決定と実行接続をサポートします。
            </p>
          </header>

          {/* ===== エラー表示 ===== */}
          {error && (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              {error}
            </div>
          )}

          {companyId && (
            <>
              <nav aria-label="組織論点ダッシュボードの表示切り替え" className="flex gap-2">
                {([['requests', '個別依頼'], ['topics', '全社論点']] as const).map(([value, label]) => (
                  <button key={value} type="button" aria-pressed={section === value} onClick={() => {
                    setRequestForTopic(null);
                    setSection(value);
                  }} className={`rounded-lg px-4 py-2 text-sm font-semibold ${section === value ? 'bg-accent-action text-white' : 'border border-slate-200 bg-white text-slate-700'}`}>
                    {label}
                  </button>
                ))}
              </nav>
              <details open className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <summary className="cursor-pointer font-semibold text-slate-900">この画面の使い方</summary>
                {section === 'requests' ? (
                  <ol className="mt-3 list-inside list-decimal space-y-2 text-sm leading-6 text-slate-700">
                    <li>「未対応・対応中・完了・すべて」で依頼を絞り、カードを押して内容を開きます。0件なら、その条件に該当する依頼はありません。</li>
                    <li>担当者を決めます。「この依頼を引き受ける」は自分が担当、「担当を変更」は一覧から選んだ管理者への変更です。</li>
                    <li>「本人へ返す文章」に入力し、「返答を送る」または「返答して完了する」を押します。管理者メモ欄は本人には表示されません。</li>
                    <li>個別依頼を全社で扱う場合は、依頼を完了してから「全社論点の下書きを作る」を選びます。下書きは公開するまで社員には表示されません。</li>
                  </ol>
                ) : (
                  <ol className="mt-3 list-inside list-decimal space-y-2 text-sm leading-6 text-slate-700">
                    <li>「手動で新しい全社論点を作成」を押すか、完了した個別依頼から下書きを作ります。</li>
                    <li>論点名、繰り返し起きる認識のズレ、会社としてそろえる判断基準、決まった対応を記入します。次に行うことを記載する場合は、担当と期限も入力します。</li>
                    <li>「下書きを保存」で保存し、「公開前に確認」で社員に見える内容を確認します。個人を推測できる情報がないことを確認してから「全社に公開」を押します。</li>
                    <li>公開後は全社すり合わせルームに表示されます。STAGE3・STAGE4へつなぐ場合は、ルームの論点詳細から候補を送り、各STAGEで内容を確認して採用先を記録します。候補を送っただけでは計画に反映されません。</li>
                  </ol>
                )}
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                  {!aiGenerationEnabled && 'AIによる全社再集計は停止中です。'}この画面での手動作成では個人の投稿をAIに送りません。個別依頼を送る前のAI整理は別機能で、入力内容を外部AIサービスへ送信して処理します。
                </p>
              </details>
              {section === 'requests' ? (
                <UnhandledAlignmentRequestsSection companyId={companyId} onCreateTopicDraft={(id) => {
                  setRequestForTopic(id);
                  setSection('topics');
                }} />
              ) : <TopicPublicationPanel key={companyId} companyId={companyId} requestId={requestForTopic} />}
            </>
          )}

          {/* ===== 再集計ボタン ===== */}
          {!aiGenerationEnabled && (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <p>
                AIによる全社再集計は停止中です。管理者は投稿本文を使わず、全社論点を直接作成・確認して公開できます。
              </p>
              <button type="button" onClick={() => { setRequestForTopic(null); setSection('topics'); }}
                className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100">
                全社論点を手動で作成
              </button>
            </div>
          )}
          <div className="flex items-center justify-between">
            <div>
              {insight && (
                <p className="text-sm text-slate-500">
                  最終更新: {new Date(insight.generated_at).toLocaleString('ja-JP')} /{' '}
                  集計元ケース数: {insight.source_case_count}件
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={generating || loading || !aiGenerationEnabled}
              className="rounded-xl bg-accent-action px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {generating ? 'AI集計中...' : '最新の投稿をもとに再集計'}
            </button>
          </div>

          {/* ===== ローディング ===== */}
          {loading && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
              読み込み中...
            </div>
          )}

          {/* ===== データがない場合 ===== */}
          {!loading && !insight && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
              <p className="text-sm text-slate-600">
                {aiGenerationEnabled ? 'まだ集計結果がありません。「最新の投稿をもとに再集計」から集計できます。' : 'AI集計結果はありません。全社論点タブから、管理者が内容を直接入力して公開できます。'}
              </p>
            </div>
          )}

          {/* ===== 全体サマリーと主要指標 ===== */}
          {!loading && insight && (
            <>
              <section className="grid grid-cols-1 gap-6 md:grid-cols-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p className="text-xs font-semibold text-slate-500">対象投稿件数</p>
                  <p className="mt-2 text-3xl font-bold text-slate-950">
                    {insight.source_case_count}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">件</p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p className="text-xs font-semibold text-slate-500">AI抽出論点数</p>
                  <p className="mt-2 text-3xl font-bold text-slate-950">
                    {insight.insights.length}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">個</p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p className="text-xs font-semibold text-slate-500">STAGE3反映候補</p>
                  <p className="mt-2 text-3xl font-bold text-slate-950">
                    {stage3Candidates}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">件</p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <p className="text-xs font-semibold text-slate-500">STAGE4 OKR化候補</p>
                  <p className="mt-2 text-3xl font-bold text-slate-950">
                    {stage4Candidates}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">件</p>
                </div>
              </section>

              <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <h2 className="text-xl font-bold text-slate-950">全体サマリー</h2>
                <p className="mt-3 text-sm leading-7 text-slate-700">{insight.summary}</p>
              </section>

              {/* ===== グラフセクション ===== */}
              <section className="grid grid-cols-1 gap-6 md:grid-cols-2">
                {/* カテゴリー別件数 */}
                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h3 className="text-lg font-bold text-slate-950">カテゴリー別件数</h3>
                  {categoryChartData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={Math.max(300, categoryChartData.length * 50)}>
                      <BarChart data={categoryChartData} layout="vertical">
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis type="number" />
                        <YAxis dataKey="name" type="category" width={150} />
                        <Tooltip />
                        <Bar dataKey="count" fill="#0088FE" />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="mt-4 text-sm text-slate-500">データがありません。</p>
                  )}
                </div>

                {/* リスクレベル別件数 */}
                <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h3 className="text-lg font-bold text-slate-950">リスクレベル別件数</h3>
                  {priorityChartData.some((d) => d.value > 0) ? (
                    <ResponsiveContainer width="100%" height={300}>
                      <PieChart>
                        <Pie
                          data={priorityChartData}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          label={(entry) => (entry.value as number) > 0 ? `${entry.name}: ${entry.value}` : ''}
                          outerRadius={80}
                          fill="#8884d8"
                          dataKey="value"
                        >
                          {priorityChartData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <p className="mt-4 text-sm text-slate-500">データがありません。</p>
                  )}
                </div>
              </section>

              {/* ===== 優先度ランキング ===== */}
              {priorityRanking.length > 0 && (
                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h2 className="text-xl font-bold text-slate-950">優先度ランキング（トップ5）</h2>
                  <div className="mt-4 space-y-3">
                    {priorityRanking.map((ins, idx) => (
                      <div key={idx} className="flex items-center justify-between rounded-lg bg-slate-50 p-4">
                        <div className="flex-1">
                          <p className="text-sm font-semibold text-slate-950">{idx + 1}. {ins.title}</p>
                          <div className="mt-1 flex gap-4">
                            {ins.priorityScore !== undefined && (
                              <span className="text-xs text-slate-600">
                                スコア: {ins.priorityScore}
                              </span>
                            )}
                            {ins.importance && (
                              <span className="text-xs text-slate-600">
                                重要度: {ins.importance}
                              </span>
                            )}
                            {ins.urgency && (
                              <span className="text-xs text-slate-600">
                                緊急度: {ins.urgency}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="h-8 w-16 rounded-full bg-gradient-to-r from-blue-400 to-blue-600 flex items-center justify-center text-white text-xs font-bold">
                          {Math.round((ins.priorityScore ?? 0) / 10)}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* ===== 論点カード（詳細表示対応） ===== */}
              <section className="space-y-4">
                <h2 className="text-xl font-bold text-slate-950">論点・インサイト（詳細表示）</h2>
                {insight.insights.length > 0 ? (
                  insight.insights.map((ins, idx) => (
                    <article
                      key={idx}
                      className="rounded-2xl border border-slate-200 bg-white shadow-sm"
                    >
                      {/* カードヘッダー */}
                      <div
                        onClick={() => setExpandedInsight(expandedInsight === idx ? null : idx)}
                        className="cursor-pointer p-6"
                      >
                        <div className="flex items-start justify-between">
                          <div className="flex-1">
                            <h3 className="text-lg font-bold text-slate-950">{ins.title}</h3>
                            <p className="mt-2 text-sm leading-7 text-slate-700">{ins.description}</p>

                            <div className="mt-4 flex flex-wrap gap-3">
                              {ins.priorityScore !== undefined && (
                                <div className="rounded-lg bg-blue-50 px-3 py-1">
                                  <p className="text-xs font-semibold text-blue-700">
                                    優先度: {ins.priorityScore}
                                  </p>
                                </div>
                              )}
                              {ins.importance && (
                                <div className={`rounded-lg px-3 py-1 ${
                                  ins.importance === '高'
                                    ? 'bg-red-50'
                                    : ins.importance === '中'
                                    ? 'bg-caution-soft'
                                    : 'bg-zinc-100'
                                }`}>
                                  <p className={`text-xs font-semibold ${
                                    ins.importance === '高'
                                      ? 'text-red-700'
                                      : ins.importance === '中'
                                      ? 'text-caution'
                                      : 'text-zinc-700'
                                  }`}>
                                    重要度: {ins.importance}
                                  </p>
                                </div>
                              )}
                              {ins.urgency && (
                                <div className={`rounded-lg px-3 py-1 ${
                                  ins.urgency === '高'
                                    ? 'bg-red-50'
                                    : ins.urgency === '中'
                                    ? 'bg-caution-soft'
                                    : 'bg-zinc-100'
                                }`}>
                                  <p className={`text-xs font-semibold ${
                                    ins.urgency === '高'
                                      ? 'text-red-700'
                                      : ins.urgency === '中'
                                      ? 'text-caution'
                                      : 'text-zinc-700'
                                  }`}>
                                    緊急度: {ins.urgency}
                                  </p>
                                </div>
                              )}

                              {/* 共有範囲の内訳 */}
                              {ins.visibilityCounts && (
                                <div className="rounded-lg bg-slate-100 px-3 py-1">
                                  <p className="text-xs font-semibold text-slate-700">
                                    共有範囲: 匿名 {ins.visibilityCounts.anonymous} / 管理者のみ {ins.visibilityCounts.manager_only} / 名前あり {ins.visibilityCounts.named}
                                  </p>
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="text-slate-400 ml-4">
                            {expandedInsight === idx ? '▼' : '▶'}
                          </div>
                        </div>
                      </div>

                      {/* 展開コンテンツ */}
                      {expandedInsight === idx && (
                        <div className="border-t border-slate-200 p-6 space-y-6">
                          {/* 基本情報 */}
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div>
                              <p className="text-xs font-semibold text-slate-500">関連カテゴリー</p>
                              <div className="mt-1 flex flex-wrap gap-2">
                                {ins.relatedIssueTypes.map((it) => (
                                  <span
                                    key={it}
                                    className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"
                                  >
                                    {it}
                                  </span>
                                ))}
                              </div>
                            </div>

                            <div>
                              <p className="text-xs font-semibold text-slate-500">影響する部門</p>
                              <div className="mt-1 flex flex-wrap gap-2">
                                {ins.affectedDepartments.map((dept) => {
                                  const displayDept = dept === 'unknown' ? '全社横断' : dept;
                                  return (
                                    <span
                                      key={dept}
                                      className="rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-700"
                                    >
                                      {displayDept}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          {/* 影響範囲 */}
                          {ins.impactScope && (
                            <div>
                              <p className="text-xs font-semibold text-slate-500">影響範囲</p>
                              <p className="mt-1 text-sm text-slate-700">{ins.impactScope}</p>
                            </div>
                          )}

                          {/* 認識のズレ構造 */}
                          {ins.recognitionGap && (
                            <div className="rounded-lg bg-slate-50 p-4 space-y-3">
                              <p className="text-xs font-semibold text-slate-500">認識のズレ構造</p>
                              <div>
                                <p className="text-xs font-semibold text-slate-600">現場の認識</p>
                                <p className="mt-1 text-sm text-slate-700">{ins.recognitionGap.fieldView}</p>
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-slate-600">会社としての認識</p>
                                <p className="mt-1 text-sm text-slate-700">{ins.recognitionGap.companyView}</p>
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-slate-600">ズレの本質</p>
                                <p className="mt-1 text-sm text-slate-700">{ins.recognitionGap.gapEssence}</p>
                              </div>
                            </div>
                          )}

                          {/* 会社としての判断軸 */}
                          {ins.companyAxis && (
                            <div>
                              <p className="text-xs font-semibold text-slate-500">会社としての判断軸</p>
                              <p className="mt-1 text-sm text-slate-700">{ins.companyAxis}</p>
                            </div>
                          )}

                          {/* すり合わせ形式 */}
                          {ins.sessionType && (
                            <div>
                              <p className="text-xs font-semibold text-slate-500">推奨すり合わせ形式</p>
                              <p className="mt-1 text-sm text-slate-700">{ins.sessionType}</p>
                            </div>
                          )}

                          {/* 推奨アクション */}
                          <div>
                            <p className="text-xs font-semibold text-slate-500">推奨アクション</p>
                            <ul className="mt-2 space-y-1">
                              {ins.recommendedActions.map((action, i) => (
                                <li key={i} className="flex items-start gap-2 text-sm text-slate-700">
                                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                                  <span>{action}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          {/* 次アクション（詳細） */}
                          {editingNextActionsIndex === idx && editingNextActionsDraft ? (
                            // ===== 編集モード =====
                            <div className="border-t border-slate-200 pt-6">
                              <div className="mb-4 flex items-center justify-between">
                                <p className="text-xs font-semibold text-slate-500">次アクション（編集中）</p>
                              </div>

                              <div className="space-y-3">
                                {editingNextActionsDraft.map((action, i) => (
                                  <div key={i} className="rounded-lg border border-slate-300 bg-white p-4 space-y-3">
                                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                      <div>
                                        <label className="text-xs font-semibold text-slate-600">アクション名 *</label>
                                        <input
                                          type="text"
                                          value={action.title}
                                          onChange={(e) => handleUpdateNextAction(i, 'title', e.target.value)}
                                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                                          placeholder="例：評価補助項目案を作成する"
                                        />
                                      </div>
                                      <div>
                                        <label className="text-xs font-semibold text-slate-600">責任者 *</label>
                                        <input
                                          type="text"
                                          value={action.owner}
                                          onChange={(e) => handleUpdateNextAction(i, 'owner', e.target.value)}
                                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                                          placeholder="例：人事部"
                                        />
                                      </div>
                                    </div>

                                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                      <div>
                                        <label className="text-xs font-semibold text-slate-600">期限 *</label>
                                        <input
                                          type="date"
                                          value={action.dueDate}
                                          onChange={(e) => handleUpdateNextAction(i, 'dueDate', e.target.value)}
                                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                                        />
                                      </div>
                                      <div>
                                        <label className="text-xs font-semibold text-slate-600">ステータス *</label>
                                        <select
                                          value={action.status}
                                          onChange={(e) => handleUpdateNextAction(i, 'status', e.target.value)}
                                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                                        >
                                          <option value="未着手">未着手</option>
                                          <option value="準備中">準備中</option>
                                          <option value="実施予定">実施予定</option>
                                          <option value="実施済み">実施済み</option>
                                          <option value="反映済み">反映済み</option>
                                        </select>
                                      </div>
                                    </div>

                                    <div>
                                      <label className="text-xs font-semibold text-slate-600">説明</label>
                                      <textarea
                                        value={action.description || ''}
                                        onChange={(e) => handleUpdateNextAction(i, 'description', e.target.value)}
                                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                                        placeholder="詳細説明（オプション）"
                                        rows={2}
                                      />
                                    </div>

                                    <div className="flex justify-end">
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteNextAction(i)}
                                        className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                                      >
                                        削除
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>

                              <button
                                type="button"
                                onClick={handleAddNextAction}
                                className="mt-4 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                + アクションを追加
                              </button>

                              <div className="mt-6 flex gap-3">
                                <button
                                  type="button"
                                  onClick={handleSaveNextActions}
                                  disabled={savingNextActionsIndex === idx}
                                  className="rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-slate-400"
                                >
                                  {savingNextActionsIndex === idx ? '保存中...' : '保存'}
                                </button>
                                <button
                                  type="button"
                                  onClick={handleCancelEditNextActions}
                                  disabled={savingNextActionsIndex === idx}
                                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed"
                                >
                                  キャンセル
                                </button>
                              </div>
                            </div>
                          ) : ins.nextActions && ins.nextActions.length > 0 ? (
                            // ===== 表示モード =====
                            <div className="border-t border-slate-200 pt-6">
                              <div className="mb-3 flex items-center justify-between">
                                <p className="text-xs font-semibold text-slate-500">次アクション</p>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleEditNextActions(idx);
                                  }}
                                  className="rounded-lg bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                                >
                                  編集
                                </button>
                              </div>
                              <div className="mt-2 space-y-2">
                                {ins.nextActions.map((action, i) => (
                                  <div key={i} className="rounded-lg bg-slate-50 p-3 text-xs">
                                    <p className="font-semibold text-slate-700">{action.title}</p>
                                    <div className="mt-1 flex gap-4 text-slate-600">
                                      <span>責任: {action.owner}</span>
                                      <span>期限: {action.dueDate}</span>
                                      <span className={`font-semibold ${
                                        action.status === '完了' ? 'text-success' :
                                        action.status === '対応中' ? 'text-accent-ink' : 'text-slate-600'
                                      }`}>
                                        {action.status}
                                      </span>
                                    </div>
                                    {action.description && (
                                      <p className="mt-2 text-slate-600">{action.description}</p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}

                          {/* 関連する投稿 */}
                          {ins.sourceCases && ins.sourceCases.length > 0 && (
                            <div className="border-t border-slate-200 pt-6">
                              <p className="text-xs font-semibold text-slate-500">関連する投稿</p>
                              <div className="mt-2 space-y-2">
                                {ins.sourceCases.map((source, i) => (
                                  <div key={i} className="rounded-lg bg-slate-50 p-3 text-xs">
                                    <div className="flex items-center justify-between">
                                      <div>
                                        <span className={`inline-block rounded px-2 py-1 text-xs font-semibold ${
                                          source.visibilityMode === 'anonymous'
                                            ? 'bg-gray-100 text-gray-700'
                                            : source.visibilityMode === 'manager_only'
                                            ? 'bg-blue-100 text-blue-700'
                                            : 'bg-caution-soft text-caution'
                                        }`}>
                                          {source.visibilityMode === 'anonymous'
                                            ? '匿名'
                                            : source.visibilityMode === 'manager_only'
                                            ? '管理者のみ'
                                            : '名前あり'}
                                        </span>
                                        {source.userName && (
                                          <span className="ml-2 text-slate-700">
                                            {source.userName}
                                          </span>
                                        )}
                                      </div>
                                      <span className="text-slate-500">
                                        {new Date(source.createdAt).toLocaleDateString('ja-JP')}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* STAGE3/4反映候補 */}
                          {ins.strategyReflection && (
                            <div className="border-t border-slate-200 pt-6 rounded-lg bg-slate-50 p-4 space-y-3">
                              <p className="text-xs font-semibold text-slate-500">STAGE3/4への還流候補</p>
                              <div className="grid grid-cols-2 gap-4 text-xs">
                                <div>
                                  <p className="font-semibold text-slate-600">STAGE3状態</p>
                                  <p className="mt-1 text-slate-700">{ins.strategyReflection.stage3Status}</p>
                                </div>
                                <div>
                                  <p className="font-semibold text-slate-600">STAGE4 OKR化状態</p>
                                  <p className="mt-1 text-slate-700">{ins.strategyReflection.stage4Status}</p>
                                </div>
                              </div>

                              {ins.strategyReflection.generatedProjects && ins.strategyReflection.generatedProjects.length > 0 && (
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">関連プロジェクト案</p>
                                  <div className="mt-1 space-y-1">
                                    {ins.strategyReflection.generatedProjects.map((proj, i) => (
                                      <div key={i} className="text-xs text-slate-700 pl-2 border-l-2 border-slate-300">
                                        <p className="font-semibold">{proj.projectTitle} ({proj.departmentName})</p>
                                        <p>{proj.projectSummary}</p>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {ins.strategyReflection.generatedOkrs && ins.strategyReflection.generatedOkrs.length > 0 && (
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">関連OKR案</p>
                                  <div className="mt-1 space-y-2">
                                    {ins.strategyReflection.generatedOkrs.map((okr, i) => (
                                      <div key={i} className="text-xs text-slate-700 pl-2 border-l-2 border-blue-300">
                                        <p className="font-semibold">{okr.objective}</p>
                                        <p className="text-slate-600 mt-1">責任: {okr.owner}</p>
                                        <ul className="mt-1 space-y-0.5 list-inside list-disc">
                                          {okr.keyResults.map((kr, j) => (
                                            <li key={j} className="text-slate-700">{kr}</li>
                                          ))}
                                        </ul>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          <p className="text-xs text-slate-500 border-t border-slate-200 pt-4">
                            {ins.stage3Stage4Relevance}
                          </p>

                          {/* ===== 共有用下書き作成ボタン ===== */}
                          <div className="flex gap-3 border-t border-slate-200 pt-4">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCreateSharedDraft(idx);
                              }}
                              disabled={sharedDrafts[idx] || sharingInsightIndex === idx}
                              className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
                                sharedDrafts[idx]
                                  ? 'bg-success-soft text-success ring-1 ring-success cursor-default'
                                  : 'bg-blue-50 text-blue-700 ring-1 ring-blue-200 hover:bg-blue-100'
                              } ${sharingInsightIndex === idx ? 'opacity-50' : ''}`}
                            >
                              {sharingInsightIndex === idx ? '作成中...' : sharedDrafts[idx] ? '共有下書き作成済み' : '共有用に下書き作成'}
                            </button>
                          </div>

                          {/* ===== 全体すり合わせルームへの告知 ===== */}
                          {insight && insight.insights[idx] && (
                            <div className="border-t border-slate-200 pt-6">
                              <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-3">
                                <div>
                                  <p className="text-xs font-semibold text-blue-900">全体すり合わせルームへの告知</p>
                                  <p className="mt-1 text-xs leading-5 text-blue-800">
                                    ※ anonymous と manager_only の投稿者名・メールアドレスは絶対に含めないでください
                                  </p>
                                </div>

                                <textarea
                                  value={announcementDrafts[`${insight.id}-${idx}`] || ''}
                                  onChange={(e) => {
                                    setAnnouncementDrafts({
                                      ...announcementDrafts,
                                      [`${insight.id}-${idx}`]: e.target.value,
                                    });
                                  }}
                                  placeholder="全メンバーへの告知文を入力..."
                                  className="w-full rounded-lg border border-blue-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
                                  rows={4}
                                />

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handlePublishAnnouncement(idx);
                                  }}
                                  disabled={publishingAnnouncementId === `${insight.id}-${idx}`}
                                  className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
                                >
                                  {publishingAnnouncementId === `${insight.id}-${idx}` ? '公開中...' : '告知を公開'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  ))
                ) : (
                  <p className="text-sm text-slate-500">論点がありません。</p>
                )}
              </section>

              {/* ===== 部門別傾向テーブル ===== */}
              {insight.department_trends && insight.department_trends.length > 0 && (
                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h2 className="text-xl font-bold text-slate-950">部門別傾向</h2>
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 text-xs uppercase text-slate-600">
                        <tr>
                          <th className="p-3">部門名</th>
                          <th className="p-3">件数</th>
                          <th className="p-3">主なカテゴリー</th>
                          <th className="p-3">平均リスクレベル</th>
                        </tr>
                      </thead>
                      <tbody>
                        {insight.department_trends.map((trend, idx) => (
                          <tr key={idx} className="border-b border-slate-100">
                            <td className="p-3 font-semibold">{trend.departmentName}</td>
                            <td className="p-3">{trend.caseCount}件</td>
                            <td className="p-3">
                              {trend.topIssueTypes.map((it) => it.issueType).join(', ')}
                            </td>
                            <td className="p-3">
                              <span
                                className={`inline-block rounded-full px-3 py-1 text-xs font-semibold ${
                                  trend.avgRiskLevel === 'high'
                                    ? 'bg-red-100 text-red-700'
                                    : trend.avgRiskLevel === 'medium'
                                    ? 'bg-caution-soft text-caution'
                                    : 'bg-zinc-100 text-zinc-700'
                                }`}
                              >
                                {trend.avgRiskLevel}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </AdminGuard>
  );
}
