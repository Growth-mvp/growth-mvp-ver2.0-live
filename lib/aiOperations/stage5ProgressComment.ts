import { progressOf } from '@/lib/stage5/actionProgress';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import { startedPlanView } from '@/lib/stage5/startedPlans';
import { currentPlanStoreKind, planStoreFor } from '@/components/okr/execution-plan/planStores';
import { stage4ProjectRefs } from './stage4Client';
import { resolveProjectTarget } from './projectTarget';
import type { OperationProposal } from './instruction';

export type Stage5ProgressCommentIntent = { actionTitle: string; comment: string };

const COMMAND = /(?:「([^」]{1,100})」の?)?(?:実施事項|作業項目)?「([^」]{1,100})」の?(?:進捗メモ|進捗コメント)(?:を|は)「([^」]{1,500})」(?:に|へ)(?:更新|変更|修正|登録)して$/;

export function parseStage5ProgressCommentIntent(text: string): Stage5ProgressCommentIntent | null {
  const normalized = text.trim().replace(/[。.]$/, '').replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  const m = normalized.match(COMMAND);
  if (!m) return null;
  return { actionTitle: m[2].trim(), comment: m[3].trim() };
}

type Result = { kind: 'message'; text: string } | { kind: 'proposal'; proposal: Extract<OperationProposal, { kind: 'stage5.progressComment' }> };

export async function requestStage5ProgressComment(args: {
  text: string;
  intent: Stage5ProgressCommentIntent;
  companyId: string;
  strategyId: string;
  userId: string;
  role: string | null;
  departments: unknown;
  selectedProjectId: string | null;
  contextTitle: string | null;
  conversationProjectId?: string | null;
}): Promise<Result> {
  const message = (text: string): Result => ({ kind: 'message', text });
  const project = resolveProjectTarget({
    text: args.text,
    projects: stage4ProjectRefs(args.departments),
    viewedProjectId: args.selectedProjectId,
    viewedTitle: args.contextTitle,
    conversationProjectId: args.conversationProjectId,
    userId: args.userId,
  });
  if (!project) return message('どの施策の進捗メモか教えてください。施策名を含めて指示してください。');
  const isManager = args.role === 'admin' || args.role === 'manager';
  if (!isManager && project.ownerUserId !== args.userId) return message('この施策の進捗メモは、担当者か管理職が登録できます。');
  const departments = Array.isArray(args.departments) ? args.departments as Array<{ projects?: unknown[] }> : [];
  const loc = locateProject(departments, project.projectId);
  if (!loc.ok) return message('対象施策を一意に確認できませんでした。再読み込みしてください。');
  const store = planStoreFor(currentPlanStoreKind());
  const record = await store.load({ userId: args.userId, memberships: [{ companyId: args.companyId, role: 'manager' }] }, {
    companyId: args.companyId, strategyId: args.strategyId, projectId: project.projectId,
  });
  if (record.status !== 'FOUND') return message('実行開始済みの計画を確認できませんでした。STAGE4で実行開始済みか確認してください。');
  const view = startedPlanView({
    expected: { companyId: args.companyId, strategyId: args.strategyId, projectId: project.projectId },
    departmentName: project.departmentName,
    projectTitle: project.title,
    record: record.record,
  });
  if (!view) return message('実行開始済みの計画を確認できませんでした。STAGE4で実行開始済みか確認してください。');
  const matches = view.actions.filter((a) => a.title.trim() === args.intent.actionTitle);
  if (matches.length !== 1 || !matches[0].actionKey) {
    const choices = view.actions.filter((a) => a.actionKey).map((a) => `「${a.title}」`);
    return message(matches.length > 1 ? '同名の実施事項が複数あります。番号と名称で対象を指定してください。' : `実施事項「${args.intent.actionTitle}」が見つかりません。候補：${choices.join('、') || 'なし'}`);
  }
  const action = matches[0];
  const position = locateProject(departments, project.projectId);
  if (!position.ok) return message('対象施策を一意に確認できませんでした。再読み込みしてください。');
  const storedProject = departments[position.di].projects?.[position.pi] as Record<string, unknown>;
  const before = progressOf(storedProject)[action.actionKey]?.result ?? '';
  if (before === args.intent.comment) return message(`「${project.title}」の「${action.title}」の進捗メモは、すでに同じ内容です。`);
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage5.progressComment', pathname: '/execution', companyId: args.companyId, strategyId: args.strategyId,
      projectId: project.projectId, projectTitle: project.title, departmentName: project.departmentName,
      actionKey: action.actionKey, actionNo: action.no, actionTitle: action.title,
      beforeComment: before, afterComment: args.intent.comment,
    },
  };
}
