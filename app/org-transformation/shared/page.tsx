"use client";

import { useMemo, useState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import { safeGetSession } from "@/utils/supabase/client";
import { useUserStore } from "@/store/userStore";
import { TopicHandoffs } from "@/components/org-alignment/StageHandoffs";

// ===== 型定義 =====
type TopicStatus = "すり合わせ予定" | "すり合わせ中" | "対応方針決定" | "解決済み";
type TopicLifecycle = "取り組み中" | "解決済み";
type Level = "高" | "中" | "低";
type ActionStatus = "未着手" | "対応中" | "完了";
type Stage3Status = "未反映" | "反映候補" | "STAGE3確認済み";
type Stage4Status = "未反映" | "実行計画への反映候補" | "STAGE4確認済み";

type NextAction = {
  title: string;
  owner: string;
  dueDate: string;
  status: ActionStatus;
};

type MeetingNotice = {
  id: string;
  starts_at: string;
  location: string;
  agenda: string;
};

type PublicTopicUpdate = {
  id: string;
  payload: { title: string; decision?: string; progress?: string; outcome?: string; unresolvedIssues?: string[]; nextSteps?: string[] };
  published_at: string | null;
};

type TopicUpdatePayload = {
  title: string;
  decision: string;
  unresolvedIssues: string[];
  nextSteps: string[];
  progress: string;
  outcome: string;
};

type TopicUpdateRow = PublicTopicUpdate & {
  approval_status: "draft" | "pending_approval" | "published" | "rejected";
  revision: number;
  created_at: string;
};

const emptyTopicUpdate = (): TopicUpdatePayload => ({ title: "", decision: "", unresolvedIssues: [], nextSteps: [], progress: "", outcome: "" });

type TopicEditablePatch = Partial<
  Pick<
    SharedAlignmentTopic,
    | "alignmentResult"
    | "changedThings"
    | "unchangedThings"
    | "nextActions"
    | "strategyReflection"
    | "status"
    | "updatedAt"
  >
>;

type StrategyReflection = {
  stage3Status: Stage3Status;
  stage4Status: Stage4Status;
  stage3Confirmed?: boolean;
  stage4Confirmed?: boolean;
  relatedDepartments: string[];
  generatedProjects: {
    departmentName: string;
    projectTitle: string;
    projectSummary: string;
  }[];
  generatedOkrs: {
    objective: string;
    keyResults: string[];
    owner: string;
    dueDate: string;
  }[];
};

type SharedAlignmentTopic = {
  id: string;
  managedPublication?: boolean;
  companyId?: string;
  publishedAt?: string;
  title: string;
  status: TopicStatus;
  lifecycle: TopicLifecycle;
  importance: Level;
  urgency: Level;
  category: string;
  priorityScore: number;
  aiSummary: string;
  relatedCaseCount: number;
  impactScope: string;
  targetDepartments: string[];
  summary: string;
  background: string;
  recognitionGap: {
    fieldView: string;
    companyView: string;
    gapEssence: string;
  };
  companyAxis: string;
  sessionType: string;
  alignmentResult: string;
  changedThings: string[];
  unchangedThings: string[];
  nextActions: NextAction[];
  strategyReflection: StrategyReflection;
  owner: string;
  nextReviewDate: string;
  updatedAt: string;
  announcement_text?: string;
  announcement_updated_at?: string;
  meetingNotices?: MeetingNotice[];
  publicUpdates?: PublicTopicUpdate[];
};

// ===== ステータスマッピング（3状態に簡素化） =====
function mapDbStatusToUiStatus(dbStatus: string): TopicStatus {
  // DB値は既存のまま、UI表示だけ3状態に統合
  if (['draft', 'published', 'open'].includes(dbStatus)) {
    return 'すり合わせ予定';
  } else if (dbStatus === 'in_alignment') {
    return 'すり合わせ中';
  } else if (['action_planned', 'reflected', 'reflected_to_strategy'].includes(dbStatus)) {
    return '対応方針決定';
  } else if (['closed', 'resolved'].includes(dbStatus)) {
    return '解決済み';
  }
  return 'すり合わせ予定';
}

function mapUiStatusToDbStatus(uiStatus: TopicStatus): string {
  // UI表示から DB値へのマッピング（既存DB値を保持）
  switch (uiStatus) {
    case "すり合わせ予定":
      return "published";
    case "すり合わせ中":
      return "in_alignment";
    case "対応方針決定":
      return "action_planned";
    case "解決済み":
      return "closed";
    default:
      return "published";
  }
}

function mapDbStatusToLifecycle(dbStatus: string): TopicLifecycle {
  return dbStatus === "closed" || dbStatus === "resolved" ? "解決済み" : "取り組み中";
}

const filters: TopicLifecycle[] = ["取り組み中", "解決済み"];

// ===== ヘルパー関数 =====
const getStatusColor = (status: TopicStatus | TopicLifecycle | ActionStatus | Stage3Status | Stage4Status) => {
  switch (status) {
    case "すり合わせ予定":
    case "反映候補":
    case "実行計画への反映候補":
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-200";
    case "すり合わせ中":
    case "取り組み中":
    case "対応中":
      return "bg-bluegray-mist text-bluegray-deep ring-1 ring-bluegray-light";
    case "対応方針決定":
    case "STAGE3確認済み":
    case "STAGE4確認済み":
      return "bg-accent-soft text-accent-ink ring-1 ring-accent/20";
    case "完了":
    case "解決済み":
      return "bg-slate-200 text-slate-700 ring-1 ring-slate-300";
    case "未反映":
    case "未着手":
      return "bg-white text-slate-600 ring-1 ring-slate-200";
    default:
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-200";
  }
};

const getLevelColor = (level: Level) => {
  switch (level) {
    case "高":
      return "bg-caution-soft text-caution ring-1 ring-caution/20";
    case "中":
      return "bg-bluegray-mist text-bluegray-deep ring-1 ring-bluegray-light";
    case "低":
      return "bg-slate-50 text-slate-600 ring-1 ring-slate-200";
    default:
      return "bg-slate-50 text-slate-600 ring-1 ring-slate-200";
  }
};

const getPriorityColor = (score: number) => {
  if (score >= 85) return "bg-zinc-900 text-white";
  if (score >= 75) return "bg-slate-200 text-slate-900";
  return "bg-slate-100 text-slate-700";
};

const getTodayString = () => new Date().toISOString().split("T")[0];

const normalizeTextList = (text: string) =>
  text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);

const formatTextList = (items: string[]) => items.join("\n");

const emptyAction = (): NextAction => ({
  title: "",
  owner: "",
  dueDate: getTodayString(),
  status: "未着手",
});

const buildReflectionCandidate = (
  topic: SharedAlignmentTopic,
  target: "stage3" | "stage4",
): StrategyReflection => {
  const relatedDepartments = topic.targetDepartments.length > 0 ? topic.targetDepartments : topic.strategyReflection.relatedDepartments;
  const summaryBase =
    topic.alignmentResult ||
    [topic.companyAxis, ...topic.changedThings].filter(Boolean).join("。") ||
    topic.summary;

  const generatedProjects =
    target === "stage3" && topic.strategyReflection.generatedProjects.length === 0
      ? relatedDepartments.slice(0, Math.max(1, relatedDepartments.length)).map((departmentName) => ({
          departmentName,
          projectTitle: `${topic.title}への対応方針の具体化`,
          projectSummary: summaryBase || "すり合わせ結果をもとに、部門として取り組む対応方針を具体化する。",
        }))
      : topic.strategyReflection.generatedProjects;

  const generatedOkrs =
    target === "stage4" && topic.strategyReflection.generatedOkrs.length === 0
      ? [
          {
            objective: `${topic.title}に関する認識のズレを解消し、実行につなげる`,
            keyResults:
              topic.nextActions.length > 0
                ? topic.nextActions.map((action) => action.title).filter(Boolean)
                : [
                    "すり合わせ結果を関係者に共有する",
                    "変えること・変えないことを明確化する",
                    "次の対応の担当者と期限を決める",
                  ],
            owner: topic.owner || relatedDepartments.join("・") || "担当部門",
            dueDate: topic.nextReviewDate || getTodayString(),
          },
        ]
      : topic.strategyReflection.generatedOkrs;

  return {
    ...topic.strategyReflection,
    stage3Status: target === "stage3" ? "反映候補" : topic.strategyReflection.stage3Status,
    stage4Status: target === "stage4" ? "実行計画への反映候補" : topic.strategyReflection.stage4Status,
    stage3Confirmed: target === "stage3" ? false : topic.strategyReflection.stage3Confirmed,
    stage4Confirmed: target === "stage4" ? false : topic.strategyReflection.stage4Confirmed,
    relatedDepartments,
    generatedProjects,
    generatedOkrs,
  };
};

// ===== 共通コンポーネント =====
function getStageDisplayName(status: string): string {
  switch (status) {
    case "反映候補":
      return "候補";
    case "STAGE3確認済み":
    case "STAGE4確認済み":
      return "済み";
    default:
      return status;
  }
}

function EmptyState({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm leading-7 text-slate-400">{children}</p>;
}

function EditableTextSection({
  title,
  value,
  placeholder,
  onSave,
  onClear,
}: {
  title: string;
  value: string;
  placeholder: string;
  onSave: (value: string) => void;
  onClear: () => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    if (!isEditing) setDraft(value);
  }, [isEditing, value]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h4 className="font-bold text-slate-950">{title}</h4>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            編集
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg border border-danger/30 bg-white px-3 py-1.5 text-xs font-semibold text-danger transition hover:bg-danger-soft"
          >
            削除
          </button>
        </div>
      </div>

      {isEditing ? (
        <div className="mt-3 space-y-3">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={5}
            placeholder={placeholder}
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm leading-7 text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onSave(draft.trim());
                setIsEditing(false);
              }}
              className="rounded-lg bg-accent-action px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(value);
                setIsEditing(false);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              キャンセル
            </button>
          </div>
        </div>
      ) : value.trim() ? (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-slate-700">{value}</p>
      ) : (
        <EmptyState>未入力です。編集ボタンから入力してください。</EmptyState>
      )}
    </section>
  );
}

function EditableListSection({
  title,
  items,
  placeholder,
  onSave,
  onClear,
}: {
  title: string;
  items: string[];
  placeholder: string;
  onSave: (items: string[]) => void;
  onClear: () => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(formatTextList(items));

  useEffect(() => {
    if (!isEditing) setDraft(formatTextList(items));
  }, [isEditing, items]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h4 className="font-bold text-slate-950">{title}</h4>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            編集
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg border border-danger/30 bg-white px-3 py-1.5 text-xs font-semibold text-danger transition hover:bg-danger-soft"
          >
            削除
          </button>
        </div>
      </div>

      {isEditing ? (
        <div className="mt-3 space-y-3">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={6}
            placeholder={placeholder}
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm leading-7 text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
          />
          <p className="text-xs text-slate-500">1行につき1項目として保存されます。</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onSave(normalizeTextList(draft));
                setIsEditing(false);
              }}
              className="rounded-lg bg-accent-action px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover"
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(formatTextList(items));
                setIsEditing(false);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              キャンセル
            </button>
          </div>
        </div>
      ) : items.length > 0 ? (
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : (
        <EmptyState>未入力です。編集ボタンから入力してください。</EmptyState>
      )}
    </section>
  );
}

function NextActionsSection({
  actions,
  onSave,
  onClear,
}: {
  actions: NextAction[];
  onSave: (actions: NextAction[]) => void;
  onClear: () => void;
}) {
  const [editingIndex, setEditingIndex] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<NextAction>(emptyAction());

  const startEdit = (index: number) => {
    setEditingIndex(index);
    setDraft(actions[index]);
  };

  const startNew = () => {
    setEditingIndex("new");
    setDraft(emptyAction());
  };

  const saveDraft = () => {
    if (!draft.title.trim()) return;
    const cleaned: NextAction = {
      title: draft.title.trim(),
      owner: draft.owner.trim() || "未設定",
      dueDate: draft.dueDate || getTodayString(),
      status: draft.status,
    };

    if (editingIndex === "new") {
      onSave([...actions, cleaned]);
    } else if (typeof editingIndex === "number") {
      onSave(actions.map((action, index) => (index === editingIndex ? cleaned : action)));
    }

    setEditingIndex(null);
    setDraft(emptyAction());
  };

  const deleteAction = (index: number) => {
    onSave(actions.filter((_, actionIndex) => actionIndex !== index));
    if (editingIndex === index) setEditingIndex(null);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h4 className="font-bold text-slate-950">次の対応</h4>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={startNew}
            className="rounded-lg bg-accent-action px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-accent-hover"
          >
            追加
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg border border-danger/30 bg-white px-3 py-1.5 text-xs font-semibold text-danger transition hover:bg-danger-soft"
          >
            全削除
          </button>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        {actions.length === 0 && editingIndex === null ? (
          <EmptyState>未入力です。追加ボタンから次の対応を登録してください。</EmptyState>
        ) : (
          actions.map((action, index) => (
            <div key={`${action.title}-${action.owner}-${index}`} className="rounded-xl bg-slate-50 p-3">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <p className="font-semibold text-slate-950">{action.title}</p>
                <span className={`w-fit rounded-full px-3 py-1 text-xs font-semibold ${getStatusColor(action.status)}`}>
                  {action.status}
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-600">
                担当：{action.owner} ／ 期限：{action.dueDate}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => startEdit(index)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  編集
                </button>
                <button
                  type="button"
                  onClick={() => deleteAction(index)}
                  className="rounded-lg border border-danger/30 bg-white px-3 py-1.5 text-xs font-semibold text-danger transition hover:bg-danger-soft"
                >
                  削除
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {editingIndex !== null && (
        <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-sm font-bold text-slate-950">{editingIndex === "new" ? "次の対応を追加" : "次の対応を編集"}</p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs font-semibold text-slate-600 md:col-span-2">
              対応内容
              <input
                value={draft.title}
                onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
                placeholder="例：営業部門との定期的なコミュニケーションを実施する"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold text-slate-600">
              担当
              <input
                value={draft.owner}
                onChange={(event) => setDraft((current) => ({ ...current, owner: event.target.value }))}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
                placeholder="例：経営企画"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold text-slate-600">
              期限
              <input
                type="date"
                value={draft.dueDate}
                onChange={(event) => setDraft((current) => ({ ...current, dueDate: event.target.value }))}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs font-semibold text-slate-600">
              状態
              <select
                value={draft.status}
                onChange={(event) => setDraft((current) => ({ ...current, status: event.target.value as ActionStatus }))}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-800 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
              >
                <option value="未着手">未着手</option>
                <option value="対応中">対応中</option>
                <option value="完了">完了</option>
              </select>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={saveDraft}
              disabled={!draft.title.trim()}
              className="rounded-lg bg-accent-action px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-slate-200"
            >
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingIndex(null);
                setDraft(emptyAction());
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              キャンセル
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function StrategyReflectionSection({
  topic,
  onCreateStage3Candidate,
  onCreateStage4Candidate,
  onResetReflection,
}: {
  topic: SharedAlignmentTopic;
  onCreateStage3Candidate: () => void;
  onCreateStage4Candidate: () => void;
  onResetReflection: (topicId: string) => void;
}) {
  const reflection = topic.strategyReflection;
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const hasAnyCandidates = reflection.generatedProjects.length > 0 || reflection.generatedOkrs.length > 0;

  const handleResetClick = () => {
    console.log("[StrategyReflectionSection] handleResetClick called, hasAnyCandidates:", hasAnyCandidates);
    if (hasAnyCandidates) {
      console.log("[StrategyReflectionSection] Showing confirmation dialog");
      setShowResetConfirm(true);
    }
  };

  const handleConfirmReset = () => {
    console.log("[StrategyReflectionSection] handleConfirmReset called, calling onResetReflection for topic:", topic.id);
    setShowResetConfirm(false);
    onResetReflection(topic.id);
  };
  return (
    <section className="rounded-3xl border border-slate-200 bg-slate-50 p-5 md:p-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <p className="text-xs font-semibold tracking-[0.18em] text-slate-500">STAGE REFLECTION</p>
          <h4 className="mt-2 text-lg font-bold text-slate-950">戦略・実行計画への反映</h4>
          <p className="mt-2 text-sm leading-7 text-slate-700">
            この論点は、すり合わせ結果をもとに、STAGE3の事業・部門別戦略・STAGE4の実行計画への反映候補として整理されています。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${getStatusColor(reflection.stage3Status)}`}>
            STAGE3：{reflection.stage3Status}
          </span>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${getStatusColor(reflection.stage4Status)}`}>
            STAGE4：{reflection.stage4Status}
          </span>
        </div>
      </div>

      <div className="mt-5 rounded-2xl border border-slate-200 bg-white p-4">
        <p className="text-sm font-bold text-slate-950">関係部門</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {reflection.relatedDepartments.map((department) => (
            <span key={department} className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
              {department}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <h5 className="text-sm font-bold text-slate-950">生成候補プロジェクト</h5>
          <div className="mt-4 space-y-3">
            {reflection.generatedProjects.map((project, index) => (
              <div key={`${project.departmentName}-${project.projectTitle}`} className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-500">
                  {index + 1}. {project.departmentName}
                </p>
                <p className="mt-1 text-sm font-bold text-slate-950">{project.projectTitle}</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">{project.projectSummary}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <h5 className="text-sm font-bold text-slate-950">生成候補実行計画</h5>
          <div className="mt-4 space-y-4">
            {reflection.generatedOkrs.map((okr) => (
              <div key={okr.objective} className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-semibold text-slate-500">Objective</p>
                <p className="mt-1 text-sm font-bold text-slate-950">{okr.objective}</p>
                <p className="mt-3 text-xs font-semibold text-slate-500">Key Results</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-slate-700">
                  {okr.keyResults.map((kr) => (
                    <li key={kr}>{kr}</li>
                  ))}
                </ul>
                <p className="mt-3 text-xs leading-5 text-slate-600">
                  Owner：{okr.owner} ／ 期限：{okr.dueDate}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex flex-col gap-3 md:flex-row flex-1">
          {reflection.stage3Status === "未反映" ? (
            <button
              type="button"
              onClick={onCreateStage3Candidate}
              className="rounded-xl bg-accent-action px-5 py-3 text-sm font-semibold text-white transition hover:bg-accent-hover"
            >
              STAGE3 事業・部門別戦略への反映候補を作成
            </button>
          ) : (
            <a
              href="/cascade"
              className="rounded-xl bg-accent-action px-5 py-3 text-sm font-medium text-white transition hover:bg-accent-hover inline-block text-center"
            >
              STAGE3で候補を確認する{reflection.stage3Confirmed ?? false ? " ✓" : ""}
            </a>
          )}

          {reflection.stage4Status === "未反映" ? (
            <button
              type="button"
              onClick={onCreateStage4Candidate}
              className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 transition hover:bg-slate-100"
            >
              STAGE4 実行計画への反映候補を作成
            </button>
          ) : (
            <a
              href="/okr"
              className="rounded-xl bg-accent-action px-5 py-3 text-sm font-medium text-white transition hover:bg-accent-hover inline-block text-center"
            >
              STAGE4で候補を確認する{reflection.stage4Confirmed ?? false ? " ✓" : ""}
            </a>
          )}
        </div>

        {hasAnyCandidates && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={handleResetClick}
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 whitespace-nowrap"
            >
              反映状態をリセット
            </button>
            <p className="text-xs text-gray-600">
              すり合わせ内容を変更した場合や、STAGE3・STAGE4で再確認したい場合は、反映状態をリセットできます。
            </p>
          </div>
        )}
      </div>

      {showResetConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="rounded-2xl bg-white p-6 shadow-lg max-w-sm">
            <h3 className="text-base font-bold text-slate-950">反映状態のリセット</h3>
            <p className="mt-3 text-sm text-slate-700">
              STAGE3・STAGE4への反映状態をリセットしますか？削除済みの候補は復活しません。
            </p>
            <div className="mt-6 flex gap-3 justify-end">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 transition hover:bg-gray-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmReset}
                className="rounded-xl bg-accent-action px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover"
              >
                リセットする
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function TopicOwnerAssignment({ companyId, topicId }: { companyId: string; topicId: string }) {
  const [members, setMembers] = useState<Array<{ userId: string; role: string; name?: string | null; email?: string | null }>>([]);
  const [ownerUserId, setOwnerUserId] = useState("");
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const { ok, data } = await safeGetSession();
        const token = data?.session?.access_token;
        if (!ok || !token) throw new Error("再ログインしてください。");
        const headers = { Authorization: `Bearer ${token}` };
        const [ownerRes, membersRes] = await Promise.all([
          fetch(`/api/org-alignment/shared/topics/${topicId}/owner?companyId=${encodeURIComponent(companyId)}`, { headers }),
          fetch(`/api/admin/members?companyId=${encodeURIComponent(companyId)}`, { headers }),
        ]);
        if (!ownerRes.ok || !membersRes.ok) throw new Error("責任者を読み込めませんでした。");
        const [ownerData, memberData] = await Promise.all([ownerRes.json(), membersRes.json()]);
        if (!cancelled) {
          setOwnerUserId(ownerData.ownerUserId ?? "");
          setMembers(memberData.members ?? []);
        }
      } catch (failure) {
        if (!cancelled) setNotice(failure instanceof Error ? failure.message : "責任者を読み込めませんでした。");
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [companyId, topicId]);

  const save = async () => {
    setBusy(true);
    setNotice("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/owner?companyId=${encodeURIComponent(companyId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ownerUserId: ownerUserId || null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error === "mfa_required" ? "管理者の追加認証が必要です。" : result.error || "責任者を保存できませんでした。");
      setNotice("テーマ責任者を保存しました。");
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "責任者を保存できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <label className="block text-sm font-semibold text-slate-800" htmlFor={`topic-owner-${topicId}`}>テーマ責任者</label>
      <p className="mt-1 text-xs text-slate-600">このテーマの進行を担当する社員を選べます。</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <select id={`topic-owner-${topicId}`} value={ownerUserId} disabled={busy} onChange={(event) => setOwnerUserId(event.target.value)} className="min-w-64 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
          <option value="">未設定</option>
          {members.map((member) => <option key={member.userId} value={member.userId}>{member.name || member.email || member.userId}（{member.role}）</option>)}
        </select>
        <button type="button" onClick={() => void save()} disabled={busy} className="rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">保存</button>
      </div>
      {notice && <p role="status" className="mt-2 text-xs text-slate-600">{notice}</p>}
    </div>
  );
}

type RoomMeeting = MeetingNotice & {
  announced_at: string;
  invitees?: Array<{ user_id: string; response: string; name: string | null; email: string | null }>;
};

function MeetingSection({ companyId, topicId }: { companyId: string; topicId: string }) {
  const [meetings, setMeetings] = useState<RoomMeeting[]>([]);
  const [members, setMembers] = useState<Array<{ userId: string; name: string | null; email: string | null }>>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [location, setLocation] = useState("");
  const [agenda, setAgenda] = useState("");
  const [inviteeUserIds, setInviteeUserIds] = useState<string[]>([]);
  const [editingMeetingId, setEditingMeetingId] = useState<string | null>(null);
  const [meetingFormOpen, setMeetingFormOpen] = useState(false);
  const [openNotesId, setOpenNotesId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/meetings?companyId=${encodeURIComponent(companyId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "開催情報を取得できませんでした。");
      setMeetings(result.meetings ?? []);
      setMembers(result.members ?? []);
      setCanManage(result.canManage === true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "開催情報を取得できませんでした。");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [companyId, topicId]);

  const saveMeeting = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/meetings?companyId=${encodeURIComponent(companyId)}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ meetingId: editingMeetingId ?? undefined, startsAt: new Date(startsAt).toISOString(), location, agenda, inviteeUserIds }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "開催を登録できませんでした。");
      setStartsAt(""); setLocation(""); setAgenda(""); setInviteeUserIds([]); setEditingMeetingId(null); setMeetingFormOpen(false);
      setNotice(editingMeetingId ? "開催情報を更新しました。" : "開催を告知し、参加依頼を送りました。");
      await load();
      window.dispatchEvent(new Event("org-alignment-room-refresh"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "開催を登録できませんでした。");
    } finally {
      setBusy(false);
    }
  };

  const cancelMeeting = async (meetingId: string) => {
    setBusy(true);
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/meetings?companyId=${encodeURIComponent(companyId)}`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", meetingId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "開催を取り消せませんでした。");
      setNotice("開催を取り消しました。");
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "開催を取り消せませんでした。");
    } finally { setBusy(false); }
  };

  const editMeeting = (meeting: RoomMeeting) => {
    const date = new Date(meeting.starts_at);
    const localDateTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    setEditingMeetingId(meeting.id); setStartsAt(localDateTime); setLocation(meeting.location); setAgenda(meeting.agenda);
    setInviteeUserIds(meeting.invitees?.map((invitee) => invitee.user_id) ?? []);
    setMeetingFormOpen(true);
  };

  const openNotes = async (meetingId: string) => {
    if (openNotesId === meetingId) { setOpenNotesId(null); return; }
    setBusy(true);
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/meetings/${meetingId}/private-notes?companyId=${encodeURIComponent(companyId)}`, { headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "議事録を取得できませんでした。");
      setNotes(result.notes ?? ""); setOpenNotesId(meetingId);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "議事録を取得できませんでした。"); }
    finally { setBusy(false); }
  };

  const saveNotes = async () => {
    if (!openNotesId) return;
    setBusy(true);
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/meetings/${openNotesId}/private-notes?companyId=${encodeURIComponent(companyId)}`, {
        method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ notes }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "議事録を保存できませんでした。");
      setNotice("非公開の議事録を保存しました。");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "議事録を保存できませんでした。"); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      {loading && <p className="text-sm text-slate-600">開催情報を読み込んでいます…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {!loading && meetings.length === 0 && <p className="text-sm text-slate-600">このテーマの開催情報はありません。</p>}
      {meetings.map((meeting) => (
        <article key={meeting.id} className="rounded-xl border border-slate-200 p-4">
          <p className="font-semibold">{new Date(meeting.starts_at).toLocaleString("ja-JP")} {meeting.location && `／${meeting.location}`}</p>
          {meeting.agenda && <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">議題：{meeting.agenda}</p>}
          {canManage && meeting.invitees && <div className="mt-3 border-t border-slate-100 pt-3">
            <p className="text-xs font-semibold text-slate-600">参加依頼・出欠</p>
            {meeting.invitees.length === 0 ? <p className="mt-1 text-sm text-slate-500">参加者は指定されていません。</p> : (
              <ul className="mt-2 flex flex-wrap gap-2">{meeting.invitees.map((invitee) => (
                <li key={invitee.user_id} className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700">
                  {invitee.name || invitee.email || "社員"} · {invitee.response === "accepted" ? "出席" : invitee.response === "declined" ? "欠席" : "未回答"}
                </li>
              ))}</ul>
            )}
          </div>}
          {canManage && <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => void openNotes(meeting.id)} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">非公開議事録</button>
            <button type="button" onClick={() => editMeeting(meeting)} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">開催情報を編集</button>
            <button type="button" onClick={() => void cancelMeeting(meeting.id)} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600">開催を取り消す</button>
          </div>}
          {openNotesId === meeting.id && <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
            <label htmlFor={`meeting-notes-${meeting.id}`} className="text-xs font-semibold">非公開議事録</label>
            <textarea id={`meeting-notes-${meeting.id}`} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={50000} rows={5} className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm" placeholder="参加者と責任者だけが確認するメモ" />
            <button type="button" onClick={() => void saveNotes()} disabled={busy} className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-white">議事録を保存</button>
          </div>}
        </article>
      ))}
      {canManage && <details open={meetingFormOpen} onToggle={(event) => setMeetingFormOpen(event.currentTarget.open)} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <summary className="cursor-pointer text-sm font-semibold">{editingMeetingId ? "開催情報を編集する" : "すり合わせを開催する"}</summary>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold">開催日時<input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
          <label className="text-xs font-semibold">場所<input value={location} onChange={(event) => setLocation(event.target.value)} maxLength={500} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" placeholder="会議室またはオンライン" /></label>
          <label className="text-xs font-semibold sm:col-span-2">議題<textarea value={agenda} onChange={(event) => setAgenda(event.target.value)} maxLength={4000} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
          <fieldset className="sm:col-span-2">
            <legend className="text-xs font-semibold">招集する社員</legend>
            <div className="mt-2 grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">{members.map((member) => (
              <label key={member.userId} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-xs text-slate-700">
                <input type="checkbox" checked={inviteeUserIds.includes(member.userId)} onChange={(event) => setInviteeUserIds((current) => event.target.checked ? [...current, member.userId] : current.filter((id) => id !== member.userId))} />
                {member.name || member.email || "社員"}
              </label>
            ))}</div>
            <p className="mt-1 text-xs text-slate-500">匿名相談の情報から招集対象を自動選定しません。</p>
          </fieldset>
          <button type="button" disabled={busy || !startsAt} onClick={() => void saveMeeting()} className="rounded-lg bg-accent-action px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">{editingMeetingId ? "開催情報を保存" : "開催を告知して参加依頼を送る"}</button>
          {editingMeetingId && <button type="button" disabled={busy} onClick={() => { setEditingMeetingId(null); setStartsAt(""); setLocation(""); setAgenda(""); setInviteeUserIds([]); setMeetingFormOpen(false); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold sm:col-span-2">編集をやめる</button>}
        </div>
      </details>}
    </div>
  );
}

function TopicUpdatesSection({ companyId, topicId }: { companyId: string; topicId: string }) {
  const [updates, setUpdates] = useState<TopicUpdateRow[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [canApprove, setCanApprove] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [payload, setPayload] = useState<TopicUpdatePayload>(emptyTopicUpdate);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = async () => {
    setBusy(true); setError("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/updates?companyId=${encodeURIComponent(companyId)}`, { headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "活動履歴を取得できませんでした。");
      setUpdates(result.updates ?? []); setCanManage(result.canManage === true); setCanApprove(result.canApprove === true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "活動履歴を取得できませんでした。"); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, [companyId, topicId]);

  const edit = (update: TopicUpdateRow | null) => {
    setActiveId(update?.id ?? null);
    setPayload(update ? { ...emptyTopicUpdate(), ...update.payload } : emptyTopicUpdate());
    setNotice(""); setError("");
  };
  const submit = async (action: "save" | "request_approval" | "publish", update = updates.find((item) => item.id === activeId)) => {
    if (action === "publish" && !window.confirm("この内容を全社に公開しますか？")) return;
    const submittedPayload = update && activeId !== update.id ? { ...emptyTopicUpdate(), ...update.payload } : payload;
    setBusy(true); setError(""); setNotice("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/updates?companyId=${encodeURIComponent(companyId)}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ updateId: update?.id ?? null, revision: update?.revision ?? 0, action, payload: submittedPayload, reviewed: action === "publish" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "活動を保存できませんでした。");
      setNotice(action === "publish" ? "全社に公開しました。" : action === "request_approval" ? "公開承認を依頼しました。" : "下書きを保存しました。");
      setActiveId(result.update?.id ?? update?.id ?? null);
      await load();
      window.dispatchEvent(new Event("org-alignment-room-refresh"));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "活動を保存できませんでした。"); }
    finally { setBusy(false); }
  };
  const textList = (value: string) => value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const published = updates.filter((item) => item.approval_status === "published");
  const drafts = updates.filter((item) => item.approval_status !== "published");

  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {published.map((item) => (
        <article key={item.id} className="rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">{item.payload.title}</h4><time className="text-xs text-slate-500">{item.published_at ? new Date(item.published_at).toLocaleString("ja-JP") : ""}</time></div>
          {item.payload.decision && <p className="mt-3 whitespace-pre-wrap text-sm leading-6">決まったこと：{item.payload.decision}</p>}
          {item.payload.progress && <p className="mt-2 whitespace-pre-wrap text-sm leading-6">進捗：{item.payload.progress}</p>}
          {item.payload.outcome && <p className="mt-2 whitespace-pre-wrap text-sm leading-6">成果：{item.payload.outcome}</p>}
          {!!item.payload.unresolvedIssues?.length && <p className="mt-2 text-sm">未解決事項：{item.payload.unresolvedIssues.join("、")}</p>}
          {!!item.payload.nextSteps?.length && <p className="mt-2 text-sm">次の対応：{item.payload.nextSteps.join("、")}</p>}
        </article>
      ))}
      {canManage && drafts.length > 0 && <div className="space-y-2 rounded-xl bg-slate-50 p-4"><p className="text-xs font-semibold text-slate-600">下書き・承認待ち</p>
        {drafts.map((item) => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-3 text-sm">
          <span>{item.payload.title} · {item.approval_status === "pending_approval" ? "承認待ち" : item.approval_status === "rejected" ? "差し戻し" : "下書き"}</span>
          <div className="flex gap-2"><button type="button" onClick={() => edit(item)} className="rounded border border-slate-300 px-2 py-1 text-xs">開く</button>
            {canApprove && item.approval_status === "pending_approval" && <button type="button" disabled={busy} onClick={() => void submit("publish", item)} className="rounded bg-accent-action px-2 py-1 text-xs font-semibold text-white">確認して公開</button>}
          </div>
        </div>)}
      </div>}
      {canManage && <div className="rounded-xl border border-slate-200 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold sm:col-span-2">見出し<input value={payload.title} onChange={(event) => setPayload((current) => ({ ...current, title: event.target.value }))} maxLength={160} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="例：部門横断会議を開始" /></label>
          <label className="text-xs font-semibold sm:col-span-2">決まったこと<textarea value={payload.decision} onChange={(event) => setPayload((current) => ({ ...current, decision: event.target.value }))} maxLength={4000} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-semibold">未解決事項（1行ずつ）<textarea value={payload.unresolvedIssues.join("\n")} onChange={(event) => setPayload((current) => ({ ...current, unresolvedIssues: textList(event.target.value) }))} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-semibold">次の対応（1行ずつ）<textarea value={payload.nextSteps.join("\n")} onChange={(event) => setPayload((current) => ({ ...current, nextSteps: textList(event.target.value) }))} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-semibold">進捗<textarea value={payload.progress} onChange={(event) => setPayload((current) => ({ ...current, progress: event.target.value }))} maxLength={4000} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-xs font-semibold">成果<textarea value={payload.outcome} onChange={(event) => setPayload((current) => ({ ...current, outcome: event.target.value }))} maxLength={4000} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={busy || !payload.title.trim()} onClick={() => void submit("save")} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">下書き保存</button>
          <button type="button" disabled={busy || !payload.title.trim()} onClick={() => void submit("request_approval")} className="rounded-lg bg-accent-action px-3 py-2 text-xs font-semibold text-white">全社公開を依頼</button>
          <button type="button" onClick={() => edit(null)} className="rounded-lg px-3 py-2 text-xs text-slate-600">新しい活動</button>
        </div>
      </div>}
      {!busy && !published.length && !canManage && <p className="text-sm text-slate-600">公開された取り組み状況はありません。</p>}
    </div>
  );
}

type MeetingInvitation = { meetingId: string; topicId: string; topicTitle: string; startsAt: string; location: string; agenda: string };

function MeetingInvitationList() {
  const companyId = useUserStore((state) => state.companyId);
  const [invitations, setInvitations] = useState<MeetingInvitation[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = async () => {
    if (!companyId) { setInvitations([]); setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/meeting-invitations?companyId=${encodeURIComponent(companyId)}`, { headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "参加依頼を取得できませんでした。");
      setInvitations(result.invitations ?? []);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "参加依頼を取得できませんでした。"); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [companyId]);

  const respond = async (invitation: MeetingInvitation, responseValue: "accepted" | "declined") => {
    if (!companyId) return;
    setBusyId(invitation.meetingId); setError(""); setNotice("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/meetings/${invitation.meetingId}/rsvp`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ companyId, response: responseValue }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "出欠を保存できませんでした。");
      setInvitations((current) => current.filter((item) => item.meetingId !== invitation.meetingId));
      setNotice(responseValue === "accepted" ? "出席で回答しました。" : "欠席で回答しました。");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "出欠を保存できませんでした。"); }
    finally { setBusyId(null); }
  };

  return (
    <section aria-labelledby="meeting-invites-title" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="meeting-invites-title" className="font-bold text-slate-950">自分への参加依頼</h2>
        <button type="button" onClick={() => void load()} disabled={loading} className="text-xs font-semibold text-slate-600 underline">更新</button>
      </div>
      {loading && <p className="mt-2 text-sm text-slate-500">確認しています…</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-2 text-sm text-emerald-700">{notice}</p>}
      {!loading && !error && invitations.length === 0 && <p className="mt-2 text-sm text-slate-500">参加依頼はありません。</p>}
      {invitations.map((invitation) => (
        <article key={invitation.meetingId} className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-4">
          <div className="min-w-0 flex-1">
            <Link href={`/org-transformation/shared?topicId=${encodeURIComponent(invitation.topicId)}`} className="font-semibold text-slate-900 underline">{invitation.topicTitle}</Link>
            <p className="mt-1 text-sm text-slate-600">{new Date(invitation.startsAt).toLocaleString("ja-JP")} {invitation.location && `／${invitation.location}`}</p>
            {invitation.agenda && <p className="mt-1 line-clamp-2 text-xs text-slate-500">議題：{invitation.agenda}</p>}
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busyId === invitation.meetingId} onClick={() => void respond(invitation, "accepted")} className="rounded-lg bg-accent-action px-3 py-2 text-xs font-semibold text-white">出席</button>
            <button type="button" disabled={busyId === invitation.meetingId} onClick={() => void respond(invitation, "declined")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700">欠席</button>
          </div>
        </article>
      ))}
    </section>
  );
}

function TopicResolutionControl({ companyId, topicId, lifecycle, isAdmin }: { companyId: string; topicId: string; lifecycle: TopicLifecycle; isAdmin: boolean }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  if (!isAdmin || lifecycle === "解決済み") return null;
  const closeTopic = async () => {
    if (!window.confirm("このテーマを解決済みにしますか？")) return;
    setBusy(true); setNotice("");
    try {
      const { ok, data } = await safeGetSession();
      const token = data?.session?.access_token;
      if (!ok || !token) throw new Error("再ログインしてください。");
      const response = await fetch(`/api/org-alignment/shared/topics/${topicId}/resolution?companyId=${encodeURIComponent(companyId)}`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "close" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "解決状態を保存できませんでした。");
      setNotice("テーマを解決済みにしました。");
      window.dispatchEvent(new Event("org-alignment-room-refresh"));
    } catch (failure) { setNotice(failure instanceof Error ? failure.message : "解決状態を保存できませんでした。"); }
    finally { setBusy(false); }
  };
  return <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4"><button type="button" disabled={busy} onClick={() => void closeTopic()} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">解決・終了を承認</button>{notice && <span role="status" className="text-xs text-slate-600">{notice}</span>}</div>;
}

function TopicCard({
  topic,
  onExpandClick,
  isExpanded,
  onUpdateTopic,
  onCreateStage3Candidate,
  onCreateStage4Candidate,
  onResetReflection,
  isAdmin = false,
}: {
  topic: SharedAlignmentTopic;
  onExpandClick: () => void;
  isExpanded: boolean;
  onUpdateTopic: (topicId: string, patch: TopicEditablePatch) => void;
  onCreateStage3Candidate: (topic: SharedAlignmentTopic) => void;
  onCreateStage4Candidate: (topic: SharedAlignmentTopic) => void;
  onResetReflection: (topicId: string) => void;
  isAdmin?: boolean;
}) {
  const updateTopic = (patch: TopicEditablePatch) => onUpdateTopic(topic.id, patch);

  useEffect(() => {
    if (!isExpanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onExpandClick();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isExpanded, onExpandClick]);

  const nextMeeting = topic.meetingNotices?.find((meeting) => new Date(meeting.starts_at).getTime() >= Date.now());
  const latestPublicUpdate = topic.publicUpdates?.[0]?.payload;
  const latestUpdate = latestPublicUpdate?.progress || latestPublicUpdate?.decision || latestPublicUpdate?.outcome || topic.announcement_text || topic.alignmentResult || topic.summary;

  return (
    <article id={`org-topic-${topic.id}`} className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <h3 id={`org-topic-title-${topic.id}`} className="text-xl font-bold text-slate-950">{topic.title}</h3>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${getStatusColor(topic.lifecycle)}`}>
                {topic.lifecycle}
              </span>
            </div>
            <p className="mt-3 line-clamp-2 text-sm leading-6 text-slate-700">{topic.summary}</p>
            <p className="mt-3 line-clamp-2 text-xs leading-5 text-slate-500">
              {nextMeeting ? (
                <><span className="font-semibold">次の予定：</span>{new Date(nextMeeting.starts_at).toLocaleString("ja-JP")} {nextMeeting.location && `／${nextMeeting.location}`}</>
              ) : (
                <><span className="font-semibold">{latestPublicUpdate || topic.announcement_text || topic.alignmentResult ? "最新の対応：" : "状況："}</span>{latestUpdate}</>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onExpandClick}
            className="shrink-0 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition hover:bg-slate-50"
            aria-haspopup="dialog"
          >
            詳細を見る
          </button>
        </div>

      </div>

      {isExpanded && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-6" onMouseDown={onExpandClick}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`org-topic-dialog-title-${topic.id}`}
            className="max-h-[92dvh] w-full max-w-6xl overflow-y-auto rounded-3xl bg-white shadow-2xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-6 py-4 backdrop-blur sm:px-8">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">全社すり合わせテーマ</p>
                <h2 id={`org-topic-dialog-title-${topic.id}`} className="mt-1 truncate text-lg font-bold text-slate-950">{topic.title}</h2>
              </div>
              <button type="button" onClick={onExpandClick} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700" aria-label="詳細を閉じる">閉じる</button>
            </div>
            {topic.managedPublication ? (
              <div className="space-y-8 p-6 text-sm text-slate-800 sm:p-8">
                <section className="space-y-3">
                  <h3 className="text-lg font-bold">1. すり合わせること</h3>
                  <p className="font-semibold">会社としてそろえる判断基準</p>
                  <p className="whitespace-pre-wrap leading-7">{topic.companyAxis || topic.summary}</p>
                  {isAdmin && topic.companyId && <TopicOwnerAssignment companyId={topic.companyId} topicId={topic.id} />}
                </section>
                <section className="space-y-3 border-t border-slate-200 pt-6">
                  <h3 className="text-lg font-bold">2. すり合わせの場</h3>
                  {topic.companyId && <MeetingSection companyId={topic.companyId} topicId={topic.id} />}
                </section>
                <section className="space-y-4 border-t border-slate-200 pt-6">
                  <h3 className="text-lg font-bold">3. 決まったこと・取り組み状況</h3>
                  <div>
                    <p className="font-semibold">決まった対応</p>
                    <p className="mt-2 whitespace-pre-wrap leading-7">{topic.alignmentResult || "対応方針はまだ登録されていません。"}</p>
                  </div>
                  {topic.nextActions.length > 0 && (
                    <div>
                      <p className="font-semibold">次に行うこと</p>
                      <ul className="mt-2 space-y-3">
                        {topic.nextActions.map((action, index) => (
                          <li key={`${action.title}-${index}`} className="rounded-xl bg-slate-50 p-4">
                            <p className="whitespace-pre-wrap">{action.title}</p>
                            <p className="mt-2 text-slate-600">担当 {action.owner} ／ 期限 {action.dueDate}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {topic.announcement_text && <p className="whitespace-pre-wrap rounded-xl bg-accent-soft p-4">{topic.announcement_text}</p>}
                  {topic.companyId && <TopicUpdatesSection companyId={topic.companyId} topicId={topic.id} />}
                  {topic.companyId && <TopicResolutionControl companyId={topic.companyId} topicId={topic.id} lifecycle={topic.lifecycle} isAdmin={isAdmin} />}
                  {topic.companyId && topic.publishedAt && (
                    <TopicHandoffs companyId={topic.companyId} topicId={topic.id} publishedAt={topic.publishedAt} />
                  )}
                </section>
              </div>
            ) : <div className="p-6 sm:p-8">
          <div className="space-y-7">
            <section className="space-y-5">
              <h3 className="text-lg font-bold text-slate-950">1. すり合わせること</h3>
              {isAdmin && topic.companyId && <TopicOwnerAssignment companyId={topic.companyId} topicId={topic.id} />}
            {/* ① 論点の概要 */}
            <section>
              <h5 className="font-bold text-slate-950 text-base">論点の概要</h5>
              <div className="mt-3 grid gap-3 md:grid-cols-2 lg:grid-cols-4 text-xs">
                <div className="rounded-lg bg-slate-50 p-3">
                  <p className="font-medium text-slate-500">分類</p>
                  <p className="mt-1 font-semibold text-slate-900">{topic.category}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3">
                  <p className="font-medium text-slate-500">関連件数</p>
                  <p className="mt-1 font-semibold text-slate-900">{topic.relatedCaseCount}件</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3">
                  <p className="font-medium text-slate-500">影響範囲</p>
                  <p className="mt-1 font-semibold text-slate-900">{topic.impactScope}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3">
                  <p className="font-medium text-slate-500">対象部門</p>
                  <p className="mt-1 font-semibold text-slate-900">{topic.targetDepartments.join("・")}</p>
                </div>
              </div>
            </section>

            {/* ② 認識のズレ：何がズレていたのか */}
            <section>
              <h5 className="font-bold text-slate-950 text-base">② 認識のズレ</h5>
              <p className="mt-1 text-xs text-slate-500">現場と会社の見方の違い</p>
              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <div className="rounded-xl border border-accent/20 bg-accent-soft p-4">
                  <p className="font-semibold text-accent-ink">現場の認識</p>
                  <p className="mt-3 text-sm leading-7 text-zinc-800">{topic.recognitionGap.fieldView}</p>
                </div>
                <div className="rounded-lg border border-bluegray-light bg-bluegray-mist p-4">
                  <p className="font-semibold text-bluegray-deep">会社側の認識</p>
                  <p className="mt-3 text-sm leading-7 text-zinc-800">{topic.recognitionGap.companyView}</p>
                </div>
                <div className="rounded-xl border border-zinc-200 bg-white p-4">
                  <p className="font-semibold text-zinc-900">ズレの本質</p>
                  <p className="mt-3 text-sm leading-7 text-zinc-800">{topic.recognitionGap.gapEssence}</p>
                </div>
              </div>
            </section>

            {/* ③ 会社としての判断軸：会社の判断基準 */}
            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <h5 className="font-medium text-zinc-900 text-[17px]">③ 会社としての判断軸</h5>
              <p className="mt-1 text-[13px] text-zinc-600">会社が優先することと、その理由</p>
              <p className="mt-3 text-sm leading-8 text-zinc-800">{topic.companyAxis}</p>
            </section>

            {/* ④ 背景：背景情報 */}
            {topic.background && (
              <section>
                <h5 className="font-bold text-slate-950 text-base">④ 背景</h5>
                <p className="mt-3 text-sm leading-7 text-slate-700">{topic.background}</p>
              </section>
            )}

            </section>

            <section className="space-y-3 border-t border-slate-200 pt-6">
              <h3 className="text-lg font-bold text-slate-950">2. すり合わせの場</h3>
              {topic.companyId && <MeetingSection companyId={topic.companyId} topicId={topic.id} />}
            </section>

            <section className="space-y-5 border-t border-slate-200 pt-6">
              <h3 className="text-lg font-bold text-slate-950">3. 決まったこと・取り組み状況</h3>

            {isAdmin && (
              <>
                {/* ⑤ すり合わせ結果・結論：何が決まったのか */}
                <section>
                  <h5 className="font-bold text-slate-950 text-base">⑤ すり合わせ結果・結論</h5>
                  <p className="mt-1 text-xs text-slate-500">この論点についての会社としての結論</p>
                  <div className="mt-3">
                    <EditableTextSection
                      title="すり合わせ結果"
                      value={topic.alignmentResult}
                      placeholder="例：営業部門は経営からの支援が不足していると感じていたが、経営側は現場課題を十分に把握できていなかった。今後は月次で課題を共有し、支援方針を明確にすることで合意した。"
                      onSave={(alignmentResult) => updateTopic({ alignmentResult })}
                      onClear={() => updateTopic({ alignmentResult: "" })}
                    />
                    <button
                      type="button"
                      onClick={() => updateTopic({ status: "対応方針決定" })}
                      className="mt-3 rounded-lg bg-accent-action px-4 py-2 text-xs font-semibold text-white transition hover:bg-accent-hover w-full"
                    >
                      対応方針を確定する
                    </button>
                  </div>
                </section>

                {/* ⑥ 変えること / 変えないこと：対応の範囲と保つこと */}
                <section>
                  <h5 className="font-bold text-slate-950 text-base">⑥ 変えること / 変えないこと</h5>
                  <p className="mt-1 text-xs text-slate-500">対応内容と維持する方針</p>
                  <div className="mt-3 grid gap-4 md:grid-cols-2">
                    <EditableListSection
                      title="変えること"
                      items={topic.changedThings}
                      placeholder={"例：\n営業部門から経営への月次フィードバックの場を設ける\n重点案件・失注要因・現場課題を経営会議で共有する"}
                      onSave={(changedThings) => updateTopic({ changedThings })}
                      onClear={() => updateTopic({ changedThings: [] })}
                    />
                    <EditableListSection
                      title="変えないこと"
                      items={topic.unchangedThings}
                      placeholder={"例：\n営業部門が自律的に案件管理・顧客対応を行う責任は維持する\n経営がすべての案件に個別介入する運用にはしない"}
                      onSave={(unchangedThings) => updateTopic({ unchangedThings })}
                      onClear={() => updateTopic({ unchangedThings: [] })}
                    />
                  </div>
                </section>

                {/* ⑦ 次アクション：次に何をするのか */}
                <section>
                  <h5 className="font-bold text-slate-950 text-base">⑦ 次アクション</h5>
                  <p className="mt-1 text-xs text-slate-500">決まった対応を実行するための具体的な次のステップ</p>
                  <div className="mt-3">
                    <NextActionsSection
                      actions={topic.nextActions}
                      onSave={(nextActions) => updateTopic({ nextActions })}
                      onClear={() => updateTopic({ nextActions: [] })}
                    />
                  </div>
                </section>

                {/* ⑧ STAGE3 / STAGE4への反映：戦略・実行計画への連携 */}
                <section>
                  <h5 className="font-bold text-slate-950 text-base">⑧ STAGE3 / STAGE4への反映</h5>
                  <p className="mt-1 text-xs text-slate-500">この論点の結論をどう戦略・実行計画に反映させるか</p>
                  <div className="mt-3">
                    <StrategyReflectionSection
                      topic={topic}
                      onCreateStage3Candidate={() => onCreateStage3Candidate(topic)}
                      onCreateStage4Candidate={() => onCreateStage4Candidate(topic)}
                      onResetReflection={onResetReflection}
                    />
                  </div>
                </section>
              </>
            )}

            {/* ⑨ 運営からのお知らせ：補足情報 */}
            {topic.announcement_text && (
              <section>
                <h5 className="font-bold text-slate-950 text-base">⑨ 運営からのお知らせ</h5>
                <div className="mt-3 rounded-xl border border-accent/20 bg-accent-soft p-4">
                  <p className="text-sm leading-6 text-zinc-800">{topic.announcement_text}</p>
                  {topic.announcement_updated_at && (
                    <p className="mt-2 text-[13px] text-zinc-600">更新：{new Date(topic.announcement_updated_at).toLocaleString('ja-JP')}</p>
                  )}
                </div>
              </section>
            )}
            {topic.companyId && <TopicUpdatesSection companyId={topic.companyId} topicId={topic.id} />}
            {topic.companyId && <TopicResolutionControl companyId={topic.companyId} topicId={topic.id} lifecycle={topic.lifecycle} isAdmin={isAdmin} />}

            {!isAdmin && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center">
                <p className="text-sm text-slate-700">詳細の編集・確認は管理者のみです</p>
              </div>
            )}
            </section>
          </div>
        </div>}
          </div>
        </div>
      )}
    </article>
  );
}

export default function OrganizationSharedRoomPage() {
  const [selectedFilter, setSelectedFilter] = useState<TopicLifecycle>("取り組み中");
  const [expandedTopicId, setExpandedTopicId] = useState<string | null>(null);
  const [linkedTopicId, setLinkedTopicId] = useState<string | null>(null);
  const [topics, setTopics] = useState<SharedAlignmentTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");
  const [saveNotice, setSaveNotice] = useState<string>("");
  const [isAdmin, setIsAdmin] = useState(false);

  const setActiveTopic = (topicId: string | null) => {
    setExpandedTopicId(topicId);
    const url = new URL(window.location.href);
    if (topicId) url.searchParams.set('topicId', topicId);
    else url.searchParams.delete('topicId');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  };

  // ===== データ取得 =====
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('topicId');
    setLinkedTopicId(requested);
    setExpandedTopicId(requested);
    fetchTopics();
    checkAdminRole();
  }, []);

  useEffect(() => {
    if (linkedTopicId && topics.some((topic) => topic.id === linkedTopicId)) {
      document.getElementById(`org-topic-${linkedTopicId}`)?.scrollIntoView({ block: 'start' });
    }
  }, [linkedTopicId, topics]);

  useEffect(() => {
    const refreshTopics = () => { void fetchTopics(); };
    window.addEventListener("org-alignment-room-refresh", refreshTopics);
    return () => window.removeEventListener("org-alignment-room-refresh", refreshTopics);
  }, []);

  const checkAdminRole = async () => {
    try {
      const companyId = useUserStore.getState().companyId;
      if (!companyId) { setIsAdmin(false); return; }
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setIsAdmin(false);
        return;
      }

      const res = await fetch(`/api/org-alignment/shared/access?companyId=${encodeURIComponent(companyId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
      });

      if (!res.ok) {
        setIsAdmin(false);
        return;
      }

      const data = await res.json();
      setIsAdmin(data.companyId === companyId && data.role === "admin");
    } catch (err) {
      console.error("checkAdminRole error:", err);
      setIsAdmin(false);
    }
  };

  const fetchTopics = async () => {
    setLoading(true);
    setError("");

    try {
      const companyId = useUserStore.getState().companyId;
      if (!companyId) {
        setError("会社情報が確認できません。");
        setTopics([]);
        setLoading(false);
        return;
      }

      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setError("ログインしてください。");
        setTopics([]);
        setLoading(false);
        return;
      }

      const res = await fetch(`/api/org-alignment/shared/topics?companyId=${encodeURIComponent(companyId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
      });

      if (!res.ok) {
        setError("全社論点を取得できませんでした。時間をおいて再度お試しください。");
        setTopics([]);
        setLoading(false);
        return;
      }

      const resData = await res.json();
      if (resData.topics && Array.isArray(resData.topics) && resData.topics.length > 0) {
        // APIから取得したデータを変換して使用
        const convertedTopics: SharedAlignmentTopic[] = resData.topics.map((topic: any) => ({
          id: topic.id,
          managedPublication: topic.managed_publication === true,
          companyId,
          publishedAt: topic.published_at,
          title: topic.title,
          status: mapDbStatusToUiStatus(topic.status),
          lifecycle: mapDbStatusToLifecycle(topic.status),
          meetingNotices: topic.meeting_notices ?? [],
          publicUpdates: topic.public_updates ?? [],
          importance: topic.importance || "中",
          urgency: topic.urgency || "中",
          category: topic.related_issue_types?.[0] || "組織課題",
          priorityScore: topic.priority_score || 50,
          aiSummary: topic.summary || "",
          relatedCaseCount: topic.related_case_count ?? 0,
          impactScope: topic.impact_scope || "全社",
          targetDepartments: topic.affected_departments || [],
          summary: topic.summary || "",
          background: "", // APIからは取得しないため空
          recognitionGap: topic.recognition_gap || {
            fieldView: "",
            companyView: "",
            gapEssence: "",
          },
          companyAxis: topic.company_axis || "",
          sessionType: topic.session_type || "",
          alignmentResult: topic.alignment_result || "",
          changedThings: topic.changed_things || topic.change_items || [],
          unchangedThings: topic.unchanged_things || topic.keep_items || [],
          nextActions: topic.next_actions || [],
          strategyReflection: topic.strategy_reflection || {
            stage3Status: "未反映",
            stage4Status: "未反映",
            stage3Confirmed: false,
            stage4Confirmed: false,
            relatedDepartments: [],
            generatedProjects: [],
            generatedOkrs: [],
          },
          owner: "",
          nextReviewDate: "",
          updatedAt: topic.updated_at?.split("T")[0] || "",
          announcement_text: topic.announcement_text,
          announcement_updated_at: topic.announcement_updated_at,
        }));

        const requestedTopicId = new URLSearchParams(window.location.search).get("topicId");
        const requestedTopic = convertedTopics.find((topic) => topic.id === requestedTopicId);
        if (requestedTopic) {
          setSelectedFilter(requestedTopic.lifecycle);
          setActiveTopic(requestedTopic.id);
        }
        setTopics(convertedTopics);
      } else {
        // データなしの場合
        setTopics([]);
      }
    } catch (err) {
      console.error("fetchTopics error:", err);
      setError("全社論点を取得できませんでした。時間をおいて再度お試しください。");
      setTopics([]);
    } finally {
      setLoading(false);
    }
  };

  const persistTopicPatch = async (topicId: string, patch: TopicEditablePatch) => {
    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setSaveNotice("画面上に反映しました。ログイン後の環境では保存APIにも送信されます。");
        return;
      }

      const res = await fetch(`/api/org-alignment/shared/topics/${topicId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          alignment_result: patch.alignmentResult,
          changed_things: patch.changedThings,
          unchanged_things: patch.unchangedThings,
          next_actions: patch.nextActions,
          strategy_reflection: patch.strategyReflection,
          status: patch.status ? mapUiStatusToDbStatus(patch.status) : undefined,
        }),
      });

      if (!res.ok) {
        setSaveNotice("画面上に反映しました。保存APIが未対応の場合は、API側のPATCH実装を追加してください。");
        return;
      }

      setSaveNotice("保存しました。");
    } catch (err) {
      console.error("persistTopicPatch error:", err);
      setSaveNotice("画面上に反映しました。サーバー保存は確認できませんでした。");
    }
  };

  const handleUpdateTopic = (topicId: string, patch: TopicEditablePatch) => {
    const nextPatch = {
      ...patch,
      updatedAt: getTodayString(),
    };

    setTopics((currentTopics) =>
      currentTopics.map((topic) =>
        topic.id === topicId
          ? {
              ...topic,
              ...nextPatch,
            }
          : topic,
      ),
    );

    void persistTopicPatch(topicId, nextPatch);
  };

  const handleCreateStage3Candidate = async (topic: SharedAlignmentTopic) => {
    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setSaveNotice("ログインしてください。");
        return;
      }

      // 1. strategy_reflection を生成
      const strategyReflection = buildReflectionCandidate(topic, "stage3");

      // 2. トピック側の strategy_reflection を更新
      const patchRes = await fetch(`/api/org-alignment/shared/topics/${topic.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          strategy_reflection: strategyReflection,
        }),
      });

      if (!patchRes.ok) {
        setSaveNotice("STAGE3反映候補の作成に失敗しました。");
        return;
      }

      // 3. 反映候補テーブルに登録
      const res = await fetch(`/api/org-alignment/shared/topics/${topic.id}/reflection-candidates`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ target_stage: "stage3" }),
      });

      if (!res.ok) {
        setSaveNotice("STAGE3反映候補の登録に失敗しました。");
        return;
      }

      const data = await res.json();
      if (data.topic) {
        setTopics((currentTopics) =>
          currentTopics.map((t) => (t.id === topic.id ? { ...t, strategyReflection: data.topic.strategy_reflection } : t))
        );
        setSaveNotice(`✅ STAGE3への反映候補を作成しました。「${topic.title}」のプロジェクト候補がSTAGE3で確認できます。`);
      }
    } catch (err) {
      console.error("handleCreateStage3Candidate error:", err);
      setSaveNotice("❌ STAGE3反映候補の作成に失敗しました。");
    }
  };

  const handleCreateStage4Candidate = async (topic: SharedAlignmentTopic) => {
    try {
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        setSaveNotice("❌ ログインしてください。");
        return;
      }

      // 1. strategy_reflection を生成
      const strategyReflection = buildReflectionCandidate(topic, "stage4");

      // 2. トピック側の strategy_reflection を更新
      const patchRes = await fetch(`/api/org-alignment/shared/topics/${topic.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          strategy_reflection: strategyReflection,
        }),
      });

      if (!patchRes.ok) {
        setSaveNotice("❌ STAGE4反映候補の作成に失敗しました。");
        return;
      }

      // 3. 反映候補テーブルに登録
      const res = await fetch(`/api/org-alignment/shared/topics/${topic.id}/reflection-candidates`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ target_stage: "stage4" }),
      });

      if (!res.ok) {
        setSaveNotice("❌ STAGE4反映候補の登録に失敗しました。");
        return;
      }

      const data = await res.json();
      if (data.topic) {
        setTopics((currentTopics) =>
          currentTopics.map((t) => (t.id === topic.id ? { ...t, strategyReflection: data.topic.strategy_reflection } : t))
        );
        setSaveNotice(`✅ STAGE4への実行計画候補を作成しました。「${topic.title}」の実行計画候補がSTAGE4で確認できます。`);
      }
    } catch (err) {
      console.error("handleCreateStage4Candidate error:", err);
      setSaveNotice("❌ STAGE4反映候補の作成に失敗しました。");
    }
  };

  const handleResetReflection = async (topicId: string) => {
    try {
      console.log("[handleResetReflection] Starting reset for topicId:", topicId);
      const { ok, data: sessionData } = await safeGetSession();
      if (!ok || !sessionData?.session?.access_token) {
        console.warn("[handleResetReflection] Not authenticated");
        setSaveNotice("ログインしてください。");
        return;
      }

      const res = await fetch('/api/org-alignment/shared/topics/reset-reflection', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ shared_topic_id: topicId }),
      });

      console.log("[handleResetReflection] API response status:", res.status);
      const resData = await res.json();
      console.log("[handleResetReflection] API response data:", resData);

      if (!res.ok) {
        console.error("[handleResetReflection] API error:", resData);
        setSaveNotice(`❌ 反映状態のリセットに失敗しました。(${res.status})`);
        return;
      }

      // トピックの strategyReflection を更新（状態を「未反映」に戻す）
      setTopics((currentTopics) => {
        console.log("[handleResetReflection] Resetting to未反映 state");
        return currentTopics.map((t) => {
          if (t.id === topicId) {
            const newStatus = {
              stage3Status: "未反映" as Stage3Status,
              stage4Status: "未反映" as Stage4Status,
              stage3Confirmed: false,
              stage4Confirmed: false,
            };
            console.log("[handleResetReflection] New status:", newStatus);

            return {
              ...t,
              strategyReflection: {
                ...t.strategyReflection,
                ...newStatus,
              },
            };
          }
          return t;
        });
      });

      setSaveNotice("✅ 反映状態をリセットしました。");
    } catch (err) {
      console.error("[handleResetReflection] Caught error:", err);
      setSaveNotice("❌ 反映状態のリセットに失敗しました。");
    }
  };

  const filteredTopics = useMemo(() => {
    return topics.filter((topic) => topic.lifecycle === selectedFilter);
  }, [selectedFilter, topics]);

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-950 sm:px-6 md:py-12 lg:px-10">
      <div className="mx-auto max-w-6xl space-y-8">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-[0.2em] text-slate-500">ORGANIZATION SHARED ROOM</p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">全社すり合わせ</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">会社として向き合うテーマと、決まったこと・取り組み状況を確認できます。</p>
          </div>
          <Link href="/org-transformation" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50">
            違和感を相談する
          </Link>
        </header>

        <MeetingInvitationList />

        <section className="space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-slate-950">テーマ</h2>
              <p className="mt-1 text-sm text-slate-600">公開されたテーマを選ぶと詳細を確認できます。</p>
            </div>
          </div>

          {linkedTopicId && !loading && !error && !topics.some((topic) => topic.id === linkedTopicId) && (
            <p className="text-sm text-slate-600">指定された全社論点は現在表示できません。</p>
          )}

          <div className="flex flex-wrap gap-3">
            {filters.map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setSelectedFilter(filter)}
                className={`rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
                  selectedFilter === filter
                    ? "bg-accent-action text-white shadow"
                    : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                }`}
                aria-pressed={selectedFilter === filter}
              >
                {filter}
                <span className={`ml-2 text-xs ${selectedFilter === filter ? "text-white/80" : "text-slate-500"}`}>
                  {topics.filter((topic) => topic.lifecycle === filter).length}
                </span>
              </button>
            ))}
          </div>

          {saveNotice && (
            <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm">
              {saveNotice}
            </div>
          )}

          <div className="space-y-6">
            {filteredTopics.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-slate-600">
                {loading ? "テーマを読み込んでいます…" : error ? error : topics.length === 0 ? 'まだ全社テーマはありません。' : `「${selectedFilter}」のテーマはありません。`}
                {topics.length === 0 && isAdmin && (
                  <div><Link href="/admin/org-insights" className="mt-3 inline-flex rounded-lg bg-accent-action px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover">テーマを確認する</Link></div>
                )}
              </div>
            ) : (
              filteredTopics.map((topic) => (
                <TopicCard
                  key={topic.id}
                  topic={topic}
                  onExpandClick={() => setActiveTopic(expandedTopicId === topic.id ? null : topic.id)}
                  isExpanded={expandedTopicId === topic.id}
                  onUpdateTopic={handleUpdateTopic}
                  onCreateStage3Candidate={handleCreateStage3Candidate}
                  onCreateStage4Candidate={handleCreateStage4Candidate}
                  onResetReflection={handleResetReflection}
                  isAdmin={isAdmin}
                />
              ))
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
