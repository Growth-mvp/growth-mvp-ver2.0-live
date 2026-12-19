"use client";

import { useMemo, useState, useEffect } from "react";
import {
  requestOrgAlignmentCase,
  getOrgAlignmentCasesByUser,
  deleteOrgAlignmentCase,
  type OrgAlignmentCaseListItem,
} from "@/utils/supabase";
import { safeGetSession } from "@/utils/supabase/client";
import { aiFetch } from '@/utils/aiFetch';
import { useUserStore } from "@/store/userStore";
import { useStrategyStore } from "@/store/strategyStore";
import OrgAlignmentFixedIntakeForm from "@/components/org-transformation/OrgAlignmentFixedIntakeForm";
import OrgAlignmentIntakeReviewCard from "@/components/org-transformation/OrgAlignmentIntakeReviewCard";
import { isOrgAlignmentVisibilityMode } from "@/utils/supabase/org-alignment-visibility";
import { URGENCY_LEVEL_LABEL } from "@/lib/orgAlignment/urgency";
import OrgAlignmentMyRequestsSection from "@/components/org-transformation/OrgAlignmentMyRequestsSection";
import AlignmentDraftDialog from "@/components/org-transformation/AlignmentDraftDialog";
import ConsentedOrgKnowledgePanel from "@/components/org-transformation/ConsentedOrgKnowledgePanel";
import { emptyAlignmentDraft, normalizeAlignmentDraft } from "@/lib/orgAlignment/alignmentDraft";
import {
  type VisibilityMode,
  type CounterpartyType,
  type OrgAlignmentStatus,
  type OrgAlignmentIssueType,
  type CompanyRecognitionMode,
  type OrgAlignmentResult,
  type AlignmentDraftSections,
} from "@/types/org-alignment";

// ===== 選択肢定義 =====
const counterpartyOptions = [
  { value: "executive" as const, label: "経営" },
  { value: "manager" as const, label: "上司・管理職" },
  { value: "own_department" as const, label: "自部門" },
  { value: "other_department" as const, label: "他部門・関連部門" },
  { value: "backoffice" as const, label: "管理部門" },
  { value: "field_member" as const, label: "現場メンバー" },
  { value: "customer" as const, label: "顧客" },
  { value: "unknown" as const, label: "特定できない" },
  { value: "other" as const, label: "その他" },
];

const visibilityOptions = [
  {
    value: "anonymous" as const,
    label: "匿名で共有",
    description: "会社の管理者には入力者の情報が表示される場合があります。",
  },
  {
    value: "manager_only" as const,
    label: "この会社の管理者全員に共有",
    description: "この会社の管理者全員に、入力者の名前が表示されます。担当の管理者だけに限ることはできません。",
  },
  {
    value: "named" as const,
    label: "名前を出して共有",
    description: "関係者に入力者名を共有したうえで、すり合わせを依頼します。",
  },
];

const processSteps = [
  ["STEP1", "違和感・もやもやを入力"],
  ["STEP2", "関係当事者の認識仮説を整理"],
  ["STEP3", "会社として確認すべき認識を整理"],
  ["STEP4", "擦り合わせるべきポイントを整理"],
  ["STEP5", "すり合わせの場を依頼"],
] as const;

function buildAlignmentSummary(result: OrgAlignmentResult): string {
  const points = result.alignmentPoints.map((point) => `・${point}`).join("\n");
  return [
    `起きたこと：${result.inputSummary}`,
    `認識のズレの仮説：${result.participantRecognitionHypothesis}`,
    `すり合わせで確認したいこと：\n${points}`,
  ].join("\n\n");
}

export default function OrgTransformationPage() {
  // ===== ユーザー情報 =====
  const userStore = useUserStore();
  const currentUserId = userStore.user?.id ?? null;
  const currentCompanyId = userStore.companyId ?? null;

  // ===== 戦略情報 =====
  const strategyStore = useStrategyStore();
  const currentStrategyId = strategyStore.strategyId ?? null;

  // ===== 入力フォームstate =====
  const [intakeDraft, setIntakeDraft] = useState<{
    situation_text?: string;
    my_recognition_text?: string;
    ideal_text?: string;
    expectation_text?: string;
    counterparty_type?: CounterpartyType;
    counterparty_detail?: string;
  }>({});
  const [intakeComplete, setIntakeComplete] = useState(false);
  const [visibilityMode, setVisibilityMode] =
    useState<VisibilityMode>("manager_only");

  // ===== 生成・依頼state =====
  const [isGenerating, setIsGenerating] = useState(false);
  const [alignmentResult, setAlignmentResult] =
    useState<OrgAlignmentResult | null>(null);
  const [savedCaseId, setSavedCaseId] = useState<string | null>(null);
  const [isRequesting, setIsRequesting] = useState(false);
  const [requestDone, setRequestDone] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [summaryDraft, setSummaryDraft] = useState<string>("");
  const [alignmentDraft, setAlignmentDraft] = useState<AlignmentDraftSections>(emptyAlignmentDraft);
  const [alignmentDraftOpen, setAlignmentDraftOpen] = useState(false);
  const [sendNameMode, setSendNameMode] = useState<"anonymous" | "named">("anonymous");
  const [requestsRefreshKey, setRequestsRefreshKey] = useState(0);
  const [intakeInput, setIntakeInput] = useState<{
    situationText: string;
    myRecognitionText: string;
    idealText: string;
    expectationText: string;
    counterpartyType: CounterpartyType;
    counterpartyDetail: string;
  } | null>(null);
  const [sendClientKey, setSendClientKey] = useState<string>("");
  const [displayedName, setDisplayedName] = useState<string | null>(null);
  const [requesterName, setRequesterName] = useState("");
  const [requesterDepartment, setRequesterDepartment] = useState("");
  const [displayedNameLoaded, setDisplayedNameLoaded] = useState(false);

  useEffect(() => {
    if (!currentCompanyId || sendNameMode !== "named" || displayedNameLoaded) return;
    let cancelled = false;
    (async () => {
      const { ok, data } = await safeGetSession();
      const token = ok ? data?.session?.access_token : null;
      if (!token) return;
      const res = await fetch(
        `/api/org-alignment/requests/identity?companyId=${encodeURIComponent(currentCompanyId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const body = res.ok ? await res.json() : { name: null };
      if (!cancelled) {
        setDisplayedName(body.name ?? null);
        setRequesterName((current) => (current.trim() ? current : (body.name ?? "")));
        setDisplayedNameLoaded(true);
      }
    })().catch(() => {
      if (!cancelled) setDisplayedNameLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [currentCompanyId, sendNameMode, displayedNameLoaded]);

  // ===== 履歴一覧state =====
  const [myCases, setMyCases] = useState<OrgAlignmentCaseListItem[]>([]);
  const [isLoadingCases, setIsLoadingCases] = useState(false);
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const [deletingCaseId, setDeletingCaseId] = useState<string | null>(null);

  const canSubmit = useMemo(() => {
    if (!intakeComplete) return false;
    return [
      intakeDraft.situation_text,
      intakeDraft.my_recognition_text,
      intakeDraft.ideal_text,
      intakeDraft.expectation_text,
    ].some((value) => (value || "").trim().length > 0);
  }, [intakeDraft, intakeComplete]);

  // ===== 会社切替をまたがない本人専用履歴 =====
  useEffect(() => {
    let active = true;
    setMyCases([]);
    if (!currentUserId || !currentCompanyId) { setIsLoadingCases(false); return () => { active = false; }; }
    setIsLoadingCases(true);
    void getOrgAlignmentCasesByUser(currentUserId, currentCompanyId).then((cases) => {
      if (active) setMyCases(cases);
    }).catch((error) => {
      if (active) setErrorMessage(error instanceof Error ? error.message : "自分のすり合わせ履歴の取得に失敗しました。");
    }).finally(() => { if (active) setIsLoadingCases(false); });
    return () => { active = false; };
  }, [currentUserId, currentCompanyId]);

  useEffect(() => {
    setAlignmentResult(null);
    setSavedCaseId(null);
    setIntakeInput(null);
    setIntakeDraft({});
    setIntakeComplete(false);
    setAlignmentDraft(emptyAlignmentDraft);
    setMyCases([]);
    setExpandedCaseId(null);
    setSummaryDraft("");
    setSendClientKey("");
    setRequestDone(false);
    setRequesterName("");
    setRequesterDepartment("");
    setErrorMessage("");
  }, [currentCompanyId, currentUserId]);

  // ===== 固定フォーム送信処理（直接 generate を実行） =====
  const handleFixedIntakeSubmit = async (formData: {
    situationText: string;
    myRecognitionText: string;
    idealText: string;
    expectationText: string;
    counterpartyType: CounterpartyType;
    counterpartyDetail: string;
    visibilityMode: VisibilityMode;
  }) => {
    const submittedCompanyId = currentCompanyId;
    if (!submittedCompanyId) { setErrorMessage('会社の選択を確認できません。'); return; }
    setIsGenerating(true);
    setErrorMessage("");
    setAlignmentResult(null);
    setIntakeDraft({}); // reset draft
    setIntakeComplete(false); // reset completion flag

    try {
      // Get Supabase auth session
      const {
        ok: sessionOk,
        data: sessionData,
        error: sessionError,
      } = await safeGetSession();

      if (!sessionOk || !sessionData?.session?.access_token) {
        setErrorMessage(
          "ログイン情報を確認できません。再ログインしてください。",
        );
        setIsGenerating(false);
        return;
      }

      // OpenAI APIでAI整理を実行
      const response = await aiFetch({ kind: 'org.intake', label: '認識のズレを整理しています…' }, "/api/org-alignment/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          situationText: formData.situationText,
          myRecognitionText: formData.myRecognitionText,
          idealText: formData.idealText,
          expectationText: formData.expectationText,
          counterpartyType: formData.counterpartyType || "unknown",
          counterpartyDetail: formData.counterpartyDetail,
          visibilityMode: formData.visibilityMode,
          strategyId: currentStrategyId,
          strategyContext: null,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.error ||
            `API error: ${response.status} ${response.statusText}`,
        );
      }

      const responseData = await response.json();
      // ★ DEBUG: API レスポンスのデバッグ情報をログ出力
      console.log("[ORG-ALIGNMENT DEBUG]", responseData.debug);

      const aiResult = responseData.result as OrgAlignmentResult;

      if (!aiResult) {
        throw new Error("AI整理結果が返されません。");
      }
      if (useUserStore.getState().companyId !== submittedCompanyId) return;

      // AI整理が完了したら、本人だけが読める既存の private case に保存する。
      const privateSave = await fetch('/api/org-alignment/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session.access_token}` },
        body: JSON.stringify({
          companyId: submittedCompanyId,
          caseId: null,
          intake: formData,
          aiResult: aiResult,
          draft: normalizeAlignmentDraft(aiResult.alignmentDraft),
        }),
      });
      const privateSaveBody = await privateSave.json().catch(() => ({}));
      if (!privateSave.ok || typeof privateSaveBody.caseId !== 'string') {
        throw new Error('AI整理結果は表示できますが、本人専用履歴への保存に失敗しました。再読み込み前に内容を控えてください。');
      }
      if (useUserStore.getState().companyId !== submittedCompanyId) return;

      // 入力と分析結果は private case に保存済み。管理者相談・AI二次利用は別操作。
      setIntakeInput({ ...formData });
      setSendClientKey(crypto.randomUUID());
      setSavedCaseId(privateSaveBody.caseId);
      setAlignmentResult(aiResult);
      setAlignmentDraft(normalizeAlignmentDraft(aiResult.alignmentDraft));
      setRequestDone(false);
      setVisibilityMode(formData.visibilityMode); // visibility_mode も更新
      setSummaryDraft(buildAlignmentSummary(aiResult));
      setSendNameMode("anonymous");
      setRequesterDepartment("");
      setRequesterName(displayedName ?? "");

      // 本人専用の履歴一覧を再取得
      if (currentUserId) {
        const cases = await getOrgAlignmentCasesByUser(currentUserId, submittedCompanyId);
        if (useUserStore.getState().companyId === submittedCompanyId) setMyCases(cases);
      }
    } catch (error) {
      console.error(error);
      setErrorMessage(
        error instanceof Error
          ? `認識のズレの整理に失敗しました: ${error.message}`
          : "認識のズレの整理・保存に失敗しました。時間をおいて再度お試しください。",
      );
    } finally {
      setIsGenerating(false);
    }
  };

  // ===== すり合わせ依頼処理 =====
  const handleSaveAlignmentDraft = async (sections: AlignmentDraftSections) => {
    if (!intakeInput || !alignmentResult || !currentCompanyId) {
      throw new Error('保存に必要な入力情報がありません。分析結果をもう一度開いてください。');
    }
    const { ok, data } = await safeGetSession();
    const token = ok ? data?.session?.access_token : null;
    if (!token) throw new Error('ログイン情報を確認できません。再ログインしてください。');
    const response = await fetch('/api/org-alignment/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        companyId: currentCompanyId,
        caseId: savedCaseId,
        intake: intakeInput,
        aiResult: alignmentResult,
        draft: sections,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || '下書きを保存できませんでした。');
    setSavedCaseId(body.caseId);
    setAlignmentDraft(sections);
    if (currentUserId) setMyCases(await getOrgAlignmentCasesByUser(currentUserId, currentCompanyId));
  };

  const handleOpenSavedCase = (item: OrgAlignmentCaseListItem) => {
    const result = item.ai_result as OrgAlignmentResult | null;
    if (!result) return;
    const intake = {
      situationText: item.situation_text ?? '',
      myRecognitionText: item.my_recognition_text ?? '',
      idealText: item.ideal_text ?? '',
      expectationText: item.expectation_text ?? '',
      counterpartyType: (item.counterparty_type || 'unknown') as CounterpartyType,
      counterpartyDetail: item.counterparty_detail ?? '',
    };
    setIntakeInput(intake);
    setAlignmentResult(result);
    setAlignmentDraft(normalizeAlignmentDraft(item.private_alignment_draft));
    setSavedCaseId(item.id);
    setVisibilityMode(isOrgAlignmentVisibilityMode(item.visibility_mode) ? item.visibility_mode : 'manager_only');
    setSummaryDraft(buildAlignmentSummary(result));
    setSendClientKey(crypto.randomUUID());
    setRequestDone(item.status === 'alignment_requested');
    setExpandedCaseId(item.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // ===== すり合わせ依頼処理 =====
  const handleRequestAlignment = async () => {
    if (!alignmentResult || !intakeInput || !sendClientKey) {
      setErrorMessage(
        "整理結果が見つかりません。もう一度AI整理を実行してください。",
      );
      return;
    }

    if (!summaryDraft.trim()) {
      setErrorMessage("管理者に届ける内容を入力してください。");
      return;
    }

    if (sendNameMode === "named" && !requesterName.trim()) {
      setErrorMessage("氏名を入力してください。");
      return;
    }

    setIsRequesting(true);
    setErrorMessage("");

    try {
      const {
        ok: sessionOk,
        data: sessionData,
        error: sessionError,
      } = await safeGetSession();

      if (!sessionOk || !sessionData?.session?.access_token) {
        setErrorMessage(
          "ログイン情報を確認できません。再ログインしてください。",
        );
        setIsRequesting(false);
        return;
      }

      const response = await fetch("/api/org-alignment/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          companyId: currentCompanyId,
          clientKey: sendClientKey,
          visibilityMode: sendNameMode,
          summary: summaryDraft.trim(),
          intake: intakeInput,
          aiResult: Object.fromEntries(
            Object.entries(alignmentResult).filter(([key]) => key !== "alignmentDraft"),
          ),
          requesterName: sendNameMode === "named" ? requesterName.trim() : null,
          requesterDepartment: sendNameMode === "named" ? requesterDepartment.trim() : null,
          savedCaseId,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        console.error('[requests/create] API error:', {
          status: response.status,
          error: errorData?.error,
        });
        const errorMessage =
          errorData.detail ||
          errorData.error ||
          `API error: ${response.status} ${response.statusText}`;
        throw new Error(errorMessage);
      }

      const created = (await response.json()) as { caseId?: string };
      setSavedCaseId(created.caseId ?? null);
      setRequestDone(true);
      setRequestsRefreshKey((key) => key + 1);

      // 履歴一覧を再取得
      if (currentUserId) {
        const cases = await getOrgAlignmentCasesByUser(currentUserId, currentCompanyId);
        setMyCases(cases);
      }
    } catch (error) {
      console.error(error);
      setErrorMessage(
        error instanceof Error
          ? `管理者に届けられませんでした（入力は残しています）: ${error.message}`
          : "管理者に届けられませんでした。入力は残しています。時間をおいて再度お試しください。",
      );
    } finally {
      setIsRequesting(false);
    }
  };

  // ===== 履歴削除処理 =====
  const handleDeleteCase = async (caseId: string) => {
    if (!currentUserId) {
      setErrorMessage(
        "ログインユーザー情報を確認できないため、履歴を削除できません。",
      );
      return;
    }

    const confirmed = window.confirm(
      "このすり合わせ履歴を削除します。削除後は元に戻せません。よろしいですか？",
    );

    if (!confirmed) return;

    setDeletingCaseId(caseId);
    setErrorMessage("");

    try {
      await deleteOrgAlignmentCase(caseId, currentUserId);

      setMyCases((prev) => prev.filter((item) => item.id !== caseId));
      setExpandedCaseId((prev) => (prev === caseId ? null : prev));
      if (savedCaseId === caseId) {
        setSavedCaseId(null);
        setAlignmentResult(null);
        setRequestDone(false);
      }
    } catch (error) {
      console.error(error);
      setErrorMessage(
        error instanceof Error
          ? `履歴の削除に失敗しました: ${error.message}`
          : "履歴の削除に失敗しました。時間をおいて再度お試しください。",
      );
    } finally {
      setDeletingCaseId(null);
    }
  };

  // ===== Helper関数 =====
  const getStatusLabel = (status: string) => {
    switch (status) {
      case "draft":
        return "下書き";
      case "generated":
        return "AI整理済み";
      case "alignment_requested":
        return "すり合わせ依頼済み";
      case "in_alignment":
        return "対応中";
      case "closed":
        return "完了";
      default:
        return "未設定";
    }
  };

  const formatDateTime = (value?: string | null) => {
    if (!value) return "";

    try {
      return new Intl.DateTimeFormat("ja-JP", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(value));
    } catch {
      return value;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-6 py-8 md:px-8">

      <div className="mx-auto max-w-6xl space-y-12">
        {/* ===== 1. ページヘッダー：白枠カードなし ===== */}
        <header className="px-1 py-8 md:py-12">
          <p className="mb-3 text-xs font-semibold tracking-[0.28em] text-slate-500">
            ORGANIZATION ALIGNMENT ROOM
          </p>

          <h1 className="text-3xl font-bold tracking-tight text-slate-950 md:text-5xl">
            組織変革・違和感を伝えるルーム
          </h1>

          <p className="mt-4 max-w-4xl text-xl font-semibold leading-relaxed text-slate-950 md:text-2xl">
            職場で感じた「何かおかしい」を、次の改善につなげる。
          </p>

          <p className="mt-5 max-w-4xl text-base leading-8 text-slate-700">
            仕事の中で感じる違和感やもやもや、問題に思うことを入力してください。会社の方針や、お客様に届けたい価値に照らして、事実や判断の違い、確認したい根拠を整理します。小さな気づきを早めに捉え、問題が大きくなる前に、組織の課題や仕組みを見直すためのルームです。
          </p>

          <div className="mt-6 max-w-4xl">
            <p className="text-sm font-semibold text-slate-950">使い方</p>
            <ol className="mt-2 list-decimal space-y-1 pl-6 text-sm leading-7 text-slate-700">
              <li>気になった出来事を書く</li>
              <li>AIと一緒に、事実・見方・確認したい根拠を整理する</li>
              <li>当事者とのすり合わせ文を編集・保存・ダウンロードする</li>
              <li>必要なら管理者に相談を依頼する</li>
              <li>管理者が全社的な論点と判断した場合、個人を特定できる情報を除いて「全社すり合わせルーム」で扱う</li>
            </ol>
            <p className="mt-3 text-sm leading-7 text-slate-600">
              管理者への依頼や全社公開は自動では行われません。ご自身の操作で行います。
            </p>
            <details className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
              <summary className="cursor-pointer font-semibold text-slate-950">入力例を見る</summary>
              <p className="mt-3 leading-7">
                出荷前の製品を確認したところ、検査記録には「基準内」と記載されていた。一方、現物には基準を外れているように見える箇所があった。自分では判断できず、出荷前に確認が必要だと感じている。
              </p>
            </details>
          </div>
        </header>

        {/* ===== 2. STEP1：固定4問フォームセクション ===== */}
        <section className="space-y-5">
          {!alignmentResult ? (
            <>
              {/* 固定4問フォーム - 直接 generate に繋ぐ */}
              <OrgAlignmentFixedIntakeForm
                onSubmit={handleFixedIntakeSubmit}
              />
            </>
          ) : null}
        </section>

        {/* ===== 3. 生成結果セクション（STEP2～STEP5） ===== */}
        {alignmentResult && (
          <section className="space-y-5">
            <div>
              <h2 className="mb-2 text-2xl font-bold text-slate-950">
                AIが整理した認識のズレ
              </h2>
              <p className="text-slate-600">
                入力内容を、個人や部署への批判ではなく、擦り合わせるべき認識のズレとして整理しました。
              </p>
              <p className="mt-2 text-sm text-slate-500">入力内容とAI整理結果は、分析完了時に本人専用の履歴へ保存されます。管理者を含む他の社員には見えません。履歴から確認・削除できます。共有用情報は、別途確認して登録するまで保存されません。</p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="text-xs font-semibold tracking-wide text-slate-400">
                分類
              </p>
              <p className="mt-1 font-semibold text-slate-950">
                {alignmentResult.issueType}
              </p>

              <h3 className="mt-5 text-lg font-bold text-slate-950">
                {alignmentResult.title}
              </h3>
              <p className="mt-3 text-sm leading-7 text-slate-600">
                {alignmentResult.inputSummary}
              </p>
            </div>

            {alignmentResult.urgency && (
              <div
                className={`rounded-2xl border p-6 shadow-sm ${
                  alignmentResult.urgency.level === "immediate"
                    ? "border-amber-400 bg-amber-50"
                    : alignmentResult.urgency.level === "early"
                    ? "border-blue-200 bg-blue-50/50"
                    : "border-slate-200 bg-white"
                }`}
              >
                <p className="text-xs font-semibold tracking-wide text-slate-500">
                  緊急性の目安（入力内容から見た目安で、確定判定ではありません）
                </p>
                <p className="mt-1 text-xl font-bold text-slate-950">
                  {URGENCY_LEVEL_LABEL[alignmentResult.urgency.level]}
                </p>
                <p className="mt-3 text-sm leading-7 text-slate-700">
                  判定根拠：{alignmentResult.urgency.basis}
                </p>
                <p className="mt-3 text-sm font-semibold text-slate-950">次の一歩</p>
                <p className="mt-1 text-sm leading-7 text-slate-800">
                  {alignmentResult.urgency.guidance}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p className="text-sm font-semibold text-slate-500">STEP2</p>
                <h3 className="mt-1 text-lg font-bold text-slate-950">
                  関係当事者の認識仮説
                </h3>
                <p className="mt-3 text-sm leading-7 text-slate-600">
                  {alignmentResult.participantRecognitionHypothesis}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p className="text-sm font-semibold text-slate-500">STEP3</p>
                <h3 className="mt-1 text-lg font-bold text-slate-950">
                  {alignmentResult.companyRecognitionTitle}
                </h3>
                <p className="mt-3 text-sm leading-7 text-slate-600">
                  {alignmentResult.companyRecognition}
                </p>

                {alignmentResult.companyRecognitionMode ===
                  "needs_confirmation" && (
                  <div className="mt-4 rounded-xl bg-slate-50 p-4 text-xs leading-6 text-slate-600">
                    現在、会社の戦略・部門方針・OKR・実行計画の情報が十分に連携されていないため、
                    ここでは断定ではなく、会社として確認すべき判断基準として整理しています。
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-6 shadow-sm">
              <p className="text-sm font-semibold text-blue-700">当事者とのすり合わせに使う文章案</p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                相手を説得するためではなく、事実や判断の前提を一緒に確かめるための下書きです。管理者への依頼内容には自動で含まれません。
              </p>
              <button
                type="button"
                onClick={() => setAlignmentDraftOpen(true)}
                className="mt-4 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                すり合わせ文を作成・編集
              </button>
              <AlignmentDraftDialog
                open={alignmentDraftOpen}
                onOpenChange={setAlignmentDraftOpen}
                sections={alignmentDraft}
                isPersisted={Boolean(savedCaseId)}
                urgency={alignmentResult.urgency ?? null}
                onSave={handleSaveAlignmentDraft}
              />
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="text-sm font-semibold text-slate-500">STEP4</p>
              <h3 className="mt-1 text-lg font-bold text-slate-950">
                擦り合わせるべきポイント
              </h3>

              <ul className="mt-4 space-y-3">
                {alignmentResult.alignmentPoints.map((point, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-3 text-sm leading-7 text-slate-700"
                  >
                    <span className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="text-sm font-semibold text-slate-500">STEP5</p>
              <h3 className="mt-1 text-lg font-bold text-slate-950">
                {alignmentResult.recommendedNextAction.title}
              </h3>
              <p className="mt-3 text-sm leading-7 text-slate-600">
                {alignmentResult.recommendedNextAction.detail}
              </p>

              {requestDone ? (
                <div className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
                  管理者に届けました。「依頼の状況と返答」で、状態と返答を確認できます。
                </div>
              ) : (
                <div className="mt-5 space-y-4">
                  <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
                    <p className="font-semibold text-slate-900">届け先</p>
                    <p className="mt-1">この会社の管理者（管理者の依頼一覧に表示されます。担当はまだ決まっていません）</p>
                    <p className="mt-2 text-xs text-slate-500">送信するまで、管理者には届きません。</p>
                  </div>

                  <div>
                    <label htmlFor="summaryDraft" className="block text-sm font-semibold text-slate-900">
                      管理者に届ける内容（編集できます）
                    </label>
                    <textarea
                      id="summaryDraft"
                      value={summaryDraft}
                      onChange={(e) => setSummaryDraft(e.target.value)}
                      disabled={isRequesting}
                      rows={8}
                      className="mt-2 w-full rounded-xl border border-slate-300 px-4 py-3 text-sm leading-6 text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400 disabled:bg-slate-100"
                    />
                  </div>

                  <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold text-slate-900">氏名の扱い</legend>
                    {(
                      [
                        { value: "anonymous", label: "氏名を伏せる（初期値）", description: "管理者の画面に、入力者の氏名は表示されません。" },
                        { value: "named", label: "氏名を添える", description: "管理者の画面に、あなたの氏名が表示されます。" },
                      ] as const
                    ).map((option) => (
                      <label
                        key={option.value}
                        className={`block cursor-pointer rounded-xl border p-3 text-sm ${
                          sendNameMode === option.value
                            ? "border-slate-900 ring-1 ring-slate-900"
                            : "border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="radio"
                          name="sendNameMode"
                          value={option.value}
                          checked={sendNameMode === option.value}
                          onChange={() => setSendNameMode(option.value)}
                          disabled={isRequesting}
                          className="mr-2 accent-slate-950"
                        />
                        <span className="font-semibold text-slate-950">{option.label}</span>
                        <span className="mt-1 block pl-6 text-xs text-slate-500">{option.description}</span>
                      </label>
                    ))}
                  </fieldset>

                  {sendNameMode === "named" && (
                    <div className="space-y-3 rounded-lg bg-slate-50 p-3">
                      <label className="block space-y-1 text-sm font-semibold text-slate-800">
                        氏名
                        <input value={requesterName} onChange={(event) => setRequesterName(event.target.value)}
                          maxLength={120} disabled={isRequesting} placeholder="氏名を入力してください"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" />
                      </label>
                      <label className="block space-y-1 text-sm font-semibold text-slate-800">
                        所属部署（任意）
                        <input value={requesterDepartment} onChange={(event) => setRequesterDepartment(event.target.value)}
                          maxLength={120} disabled={isRequesting} placeholder="例：営業部"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal" />
                      </label>
                      <p className="text-xs leading-5 text-slate-600">
                        入力した氏名と所属部署は、この依頼を受ける会社の管理者に表示されます。全社公開される論点には含まれません。
                        {!displayedNameLoaded && " 登録済みの氏名を確認しています…"}
                        {displayedNameLoaded && !displayedName && " アカウントに氏名が未登録の場合は、ここに入力してください。"}
                      </p>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handleRequestAlignment}
                    disabled={isRequesting || !summaryDraft.trim() || (sendNameMode === 'named' && !requesterName.trim())}
                    className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                  >
                    {isRequesting ? "届けています..." : "管理者に届ける"}
                  </button>
                </div>
              )}
            </div>

            {errorMessage && (
              <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                {errorMessage}
              </div>
            )}

            {/* 最初からやり直すボタン */}
            <button
              type="button"
              onClick={() => {
                setAlignmentResult(null);
                setSavedCaseId(null);
                setRequestDone(false);
                setIntakeInput(null);
                setSendClientKey("");
                setSummaryDraft("");
                setDisplayedNameLoaded(false);
              }}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100"
            >
              最初からやり直す
            </button>
          </section>
        )}

        <ConsentedOrgKnowledgePanel
          sourceCaseId={savedCaseId}
          source={intakeInput && alignmentResult ? {
            situationText: intakeInput.situationText,
            myRecognitionText: intakeInput.myRecognitionText,
            idealText: intakeInput.idealText,
            expectationText: intakeInput.expectationText,
            aiResult: alignmentResult as unknown as Record<string, unknown>,
          } : null}
        />

        <OrgAlignmentMyRequestsSection companyId={currentCompanyId} refreshKey={requestsRefreshKey} />

        {/* ===== 4. 自分のすり合わせ履歴 ===== */}
        <section className="space-y-5">
          <div>
            <h2 className="mb-2 text-2xl font-bold text-slate-950">
              自分のすり合わせ履歴
            </h2>
            <p className="text-slate-600">
              自分が入力し、AIで整理した認識のズレと、すり合わせ依頼の状況を確認できます。
            </p>
          </div>

          {!currentUserId && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm leading-7 text-slate-600 shadow-sm">
              ログインユーザー情報を確認できないため、履歴一覧は表示できません。
              AI整理と保存は可能ですが、後から自分の履歴として表示するにはユーザーIDの連携が必要です。
            </div>
          )}

          {currentUserId && (
            <>
              {isLoadingCases ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">
                  履歴を読み込んでいます...
                </div>
              ) : myCases.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm leading-7 text-slate-600 shadow-sm">
                  まだ保存されたすり合わせ履歴はありません。
                </div>
              ) : (
                <div className="space-y-3">
                  {myCases.map((item) => {
                    const result = item.ai_result as OrgAlignmentResult | null;
                    const isExpanded = expandedCaseId === item.id;

                    return (
                      <article
                        key={item.id}
                        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
                      >
                        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                          <div className="flex-1">
                            {/* ステータス・分類タグ */}
                            <div className="mb-3 flex flex-wrap items-center gap-2">
                              <span className="inline-block rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                                {getStatusLabel(item.status)}
                              </span>

                              {result?.issueType && (
                                <span className="inline-block rounded-full bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-500">
                                  {result.issueType}
                                </span>
                              )}
                            </div>

                            {/* タイトル（強調） */}
                            <h3 className="text-lg font-bold text-slate-950">
                              {result?.title ??
                                item.situation_text ??
                                "無題のすり合わせ"}
                            </h3>

                            {/* 要約 */}
                            <p className="mt-3 text-sm leading-relaxed text-slate-600">
                              {result?.inputSummary ?? item.situation_text}
                            </p>

                            {/* 日時 */}
                            <p className="mt-3 text-xs text-slate-400">
                              {formatDateTime(item.created_at)}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-2 md:mt-1">
                            {item.status === 'generated' && result && (
                              <button
                                type="button"
                                onClick={() => handleOpenSavedCase(item)}
                                className="rounded-lg border border-blue-300 px-4 py-2 text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-50"
                              >
                                編集を再開
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedCaseId(isExpanded ? null : item.id)
                              }
                              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100"
                            >
                              {isExpanded ? "閉じる" : "詳細を見る"}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteCase(item.id)}
                              disabled={deletingCaseId === item.id}
                              className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-600 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:bg-red-50 disabled:text-red-300"
                            >
                              {deletingCaseId === item.id
                                ? "削除中..."
                                : "削除"}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="mt-6 space-y-5 border-t border-slate-100 pt-6">
                            {/* セクション0：入力した内容 */}
                            <div className="rounded-xl border border-slate-300 bg-slate-50 p-5">
                              <p className="text-xs font-semibold tracking-wide text-slate-700">
                                入力した内容
                              </p>

                              <div className="mt-4 space-y-4">
                                {/* どんな場面でもやもやしたか */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    どんな場面でもやもやしたか
                                  </p>
                                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                                    {item.situation_text || "（記録されていません）"}
                                  </p>
                                </div>

                                {/* その時、自分はどう受け止めたか */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    その時、自分はどう受け止めたか
                                  </p>
                                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                                    {item.my_recognition_text || "（記録されていません）"}
                                  </p>
                                </div>

                                {/* 本来どうあるべきだと思うか */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    本来どうあるべきだと思うか
                                  </p>
                                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                                    {item.ideal_text || "（記録されていません）"}
                                  </p>
                                </div>

                                {/* 相手・会社・仕組みに期待していたこと */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    相手・会社・仕組みに期待していたこと
                                  </p>
                                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                                    {item.expectation_text || "（記録されていません）"}
                                  </p>
                                </div>

                                {/* 関係者情報 */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    関係している相手・部門・仕組み
                                  </p>
                                  <p className="mt-2 text-sm leading-relaxed text-slate-800">
                                    {item.counterparty_type}
                                    {item.counterparty_detail ? ` / ${item.counterparty_detail}` : ""}
                                  </p>
                                </div>

                                {/* 公開範囲 */}
                                <div>
                                  <p className="text-xs font-semibold text-slate-600">
                                    共有範囲
                                  </p>
                                  <p className="mt-2 text-sm leading-relaxed text-slate-800">
                                    {item.visibility_mode === "anonymous"
                                      ? "匿名で共有"
                                      : item.visibility_mode === "manager_only"
                                      ? "この会社の管理者全員に共有"
                                      : item.visibility_mode === "named"
                                      ? "名前を出して共有"
                                      : item.visibility_mode === "private"
                                      ? "自分だけの下書き"
                                      : item.visibility_mode || "（記録されていません）"}
                                  </p>
                                </div>
                              </div>
                            </div>

                            {result && (
                              <>
                                {/* AIが整理した認識のズレ見出し */}
                                <div className="pt-4">
                                  <h4 className="text-lg font-bold text-slate-950">
                                    AIが整理した認識のズレ
                                  </h4>
                                </div>

                                {/* 分類 */}
                                <div className="rounded-xl border border-slate-200 bg-white p-4">
                                  <p className="text-xs font-semibold text-slate-500">
                                    分類
                                  </p>
                                  <p className="mt-2 font-semibold text-slate-950">
                                    {result.issueType}
                                  </p>
                                </div>

                                    {/* セクション1：自分の認識 */}
                                <div className="rounded-2xl border border-zinc-200 bg-white p-5">
                                  <p className="text-xs font-semibold tracking-wide text-zinc-600">
                                    自分の認識
                                  </p>
                                  <p className="mt-3 text-sm leading-relaxed text-slate-800">
                                    {result.inputSummary}
                                  </p>
                                </div>

                                {/* セクション2：相手の認識（AI仮説） */}
                                <div className="rounded-xl border border-accent/20 bg-accent-soft p-5">
                                  <p className="text-xs font-semibold tracking-wide text-accent-ink">
                                    相手の認識（AI仮説）
                                  </p>
                                  <p className="mt-3 text-sm leading-relaxed text-slate-800">
                                    {result.participantRecognitionHypothesis}
                                  </p>
                                </div>

                                {/* セクション3：会社としてあるべき認識 */}
                                <div className="rounded-2xl border border-zinc-200 bg-white p-5">
                                  <p className="text-xs font-semibold tracking-wide text-zinc-600">
                                    会社としてあるべき認識
                                  </p>
                                  <p className="mt-1 text-[13px] text-zinc-600">
                                    {result.companyRecognitionTitle}
                                  </p>
                                  <p className="mt-3 text-sm leading-relaxed text-slate-800">
                                    {result.companyRecognition}
                                  </p>
                                </div>

                                {/* セクション4：すり合わせるべき論点 */}
                                <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                                  <p className="text-xs font-semibold tracking-wide text-slate-600">
                                    すり合わせるべき論点
                                  </p>
                                  <ol className="mt-4 space-y-3">
                                    {result.alignmentPoints.map((point, index) => (
                                      <li
                                        key={point}
                                        className="flex items-start gap-3 text-sm leading-relaxed text-slate-800"
                                      >
                                        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-300 text-xs font-semibold text-white">
                                          {index + 1}
                                        </span>
                                        <span>{point}</span>
                                      </li>
                                    ))}
                                  </ol>
                                </div>

                                {/* セクション5：推奨される次のアクション */}
                                <div className="rounded-2xl border border-zinc-200 bg-white p-5">
                                  <p className="text-xs font-semibold tracking-wide text-zinc-600">
                                    次の行動案
                                  </p>
                                  <p className="mt-2 font-semibold text-slate-950">
                                    {result.recommendedNextAction.title}
                                  </p>
                                  <p className="mt-3 text-sm leading-relaxed text-slate-800">
                                    {result.recommendedNextAction.detail}
                                  </p>
                                </div>

                                {/* リスク情報 */}
                                <div className="rounded-xl border border-caution/20 bg-caution-soft p-5">
                                  <p className="text-xs font-semibold tracking-wide text-caution">
                                    リスク評価
                                  </p>
                                  <p className="mt-2 text-sm font-semibold text-slate-950">
                                    {result.riskLevel === "low"
                                      ? "低"
                                      : result.riskLevel === "medium"
                                      ? "中"
                                      : "高"}
                                  </p>
                                  <p className="mt-2 text-sm leading-relaxed text-slate-800">
                                    {result.riskReason}
                                  </p>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
