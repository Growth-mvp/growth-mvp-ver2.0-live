'use client';

import { supabase } from '@/utils/supabase/client';
import { createRemotePlanOps, createRemotePlanStore, type ApiOptions } from '@/lib/stage4/plan/planClient';
import type { PlanDocActor, PlanDocKey, PlanDocRecord } from '@/lib/stage4/plan/planDocumentStore';
import { actionsOf, currentValueOf, dueYmFrom, goalAfter, goalOf, matchAction, monthOnlyClarifyOf, type Stage4Draft, type Stage4Intent, type Stage4Change } from './stage4';
import type { OperationProposal } from './instruction';
import { stableIdOf } from '@/lib/stage4/plan/projectResolver';
import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { isStage4DocumentScreenEnabled } from '@/lib/stage4/plan/documentScreenFlag';

const API: ApiOptions = {
  baseUrl: '',
  getToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
};

export const planStore = () => createRemotePlanStore(API);
export const planOps = () => createRemotePlanOps(API);

export type Stage4ProjectRef = { departmentName: string; projectId: string; title: string };

/** 計画書の画面（STAGE3から来た時の対象）と、旧画面の両方が読む形で、案件の位置を指す */
export function stage4PlanHref(project: Stage4ProjectRef): string {
  return `/okr?from=stage3&dept=${encodeURIComponent(project.departmentName)}&projectId=${encodeURIComponent(project.projectId)}&project=${encodeURIComponent(project.title)}`;
}

/** 計画書の画面が有効な環境でだけ、画面で確認できると案内する */
export function stage4ViewNote(withScreen: string, withoutScreen: string): string {
  return isStage4DocumentScreenEnabled() ? withScreen : withoutScreen;
}

export type Stage4Result =
  | { kind: 'message'; text: string }
  | { kind: 'proposal'; proposal: Extract<OperationProposal, { kind: 'stage4.plan' | 'stage4.adopt' }> }
  | { kind: 'navigate'; href: string; text: string };

const GENERATE_MESSAGE: Record<string, string> = {
  IN_PROGRESS: '実行計画書を作成中です。完了するまで待ってから、もう一度お試しください。',
  DISABLED: 'この環境では実行計画書を作成できません。',
  UNAVAILABLE: '実行計画書の保存先に接続できませんでした。時間をおいて再度お試しください。',
  NOT_FOUND: '対象の施策が見つかりませんでした。画面を再読み込みしてください。',
  DENIED: 'この会社の実行計画書を作成する権限がありません。',
  MODEL_FAILED: '実行計画書の原案を作れませんでした。時間をおいて再度お試しください。',
  FAILED: '実行計画書の作成に失敗しました。時間をおいて再度お試しください。',
};

/** プロジェクトを、指示の語句か、画面で選んでいる施策で決める。一意に決まらなければ null */
export function pickProject(
  text: string,
  projects: Stage4ProjectRef[],
  selectedProjectId: string | null,
  contextTitle: string | null = null,
): Stage4ProjectRef | null {
  const squashed = text.replace(/[\s　]+/g, '');
  const named = projects.filter((p) => p.title && squashed.includes(p.title.replace(/[\s　]+/g, '')));
  if (named.length === 1) return named[0];
  const selected = projects.find((p) => p.projectId === selectedProjectId);
  if (named.length > 1) return selected && named.some((p) => p.projectId === selected.projectId) ? selected : null;
  // A selected stable ID is stronger context than a title inferred from the URL.
  if (selected) return selected;
  const contextual = contextTitle === null ? [] : projects.filter((p) => p.title === contextTitle);
  if (contextual.length === 1) return contextual[0];
  if (contextual.length > 1) return null;
  return projects.length === 1 ? projects[0] : null;
}

export function changesFor(
  intent: Extract<Stage4Intent, { kind: 'goal' | 'due' | 'action-title' | 'action-field' | 'kpi-target' | 'kpi-field' | 'finance-amount' | 'action-add' }>,
  record: PlanDocRecord,
  now: Date,
): { changes: Stage4Change[]; edits: Record<string, string | number> } | { message: string } {
  const draft = ((record.aiDraft as { plan?: unknown }).plan ?? record.aiDraft) as Stage4Draft;
  const edits = (record.userEdits ?? {}) as Record<string, unknown>;
  if (intent.kind === 'action-add') {
    if (!intent.title || !intent.ownerRole || !intent.dueYm) return { message: '追加する実施事項名・担当・期限を指定してください。例：実施事項に「顧客ヒアリング」を担当「営業部長」期限「2027-03」で追加して' };
    if (record.adopted || record.adoption || record.startInfo) return { message: '採用・実行開始済みの計画への実施事項追加はできません。画面で計画の状態を確認してください。' };
    const period = (draft as unknown as { period?: { startYm: string; endYm: string } }).period;
    const actions = ((draft as unknown as { section2?: { actions?: Array<{ title?: string }> } }).section2?.actions) ?? [];
    if (period && (intent.dueYm < period.startYm || intent.dueYm > period.endYm)) return { message: `期限は計画期間（${period.startYm}〜${period.endYm}）の中で指定してください。` };
    if (actions.length >= 8) return { message: '実施事項は8件までです。既存の実施事項を見直してから追加してください。' };
    if (actions.some((x) => (x.title ?? '').trim() === intent.title)) return { message: '同じ名称の実施事項がすでにあります。別の名称を指定してください。' };
    return { changes: [{ itemId: '__aiAppendAction', label: '実施事項の追加', before: '追加なし', after: `${intent.title}／担当：${intent.ownerRole}／期限：${intent.dueYm}` }], edits: { __aiAppendAction: JSON.stringify({ title: intent.title, ownerRole: intent.ownerRole, dueYm: intent.dueYm }) } };
  }
  if (intent.kind === 'finance-amount') {
    const hits = (draft.section4?.financeItems ?? []).filter((f) => f.label === intent.label);
    if (hits.length !== 1) return { message: '投資・財務効果の項目名を一意に確認できません。計画書にある項目名を指定してください。' };
    const itemId = `finance:${hits[0].key}:amountYen`;
    if (edits[`finance:${hits[0].key}:confirmed`] === true) return { message: 'この財務項目は確認済みです。画面で確認状態を見直してから金額を変更してください。' };
    const before = typeof edits[itemId] === 'number' ? `${edits[itemId]}円` : '未設定';
    return { changes: [{ itemId, label: `未確認の財務項目「${intent.label}」の金額`, before, after: `${intent.amountYen}円（未確認）` }], edits: { [itemId]: intent.amountYen } };
  }
  if (intent.kind === 'goal') {
    const before = currentValueOf(draft, edits, 'goal', goalOf(draft));
    const after = goalAfter(before, intent.addition);
    return { changes: [{ itemId: 'goal', label: '目的', before, after }], edits: { goal: after } };
  }
  if (intent.kind === 'kpi-target') {
    const draft = ((record.aiDraft as { plan?: unknown }).plan ?? record.aiDraft) as Stage4Draft;
    const kpis = draft.section3?.kpis ?? [];
    const hit = matchAction(kpis.map((k, i) => ({ order: i + 1, title: k.label, kpi: k })), intent.kpiHint);
    if (!hit) return { message: 'KPIがまだありません。計画書のKPIを作ってから、もう一度指示してください。' };
    if ('ambiguous' in hit) return { message: `どのKPIの目標値か教えてください：${hit.ambiguous.join('、')}` };
    const kpi = hit.kpi;
    const itemId = `kpi:${kpi.key}:target`;
    const unitId = `kpi:${kpi.key}:unit`;
    const numericText = intent.target.replace(/[,%％人件社円万円倍日回ポイントpt]/g, '').replace(/,/g, '');
    const target = Number(numericText);
    const suffix = intent.target.replace(/％/g, '%').match(/(万円|ポイント|pt|%|人|件|社|円|倍|日|回)$/)?.[1] ?? null;
    const currentUnitValue = Object.prototype.hasOwnProperty.call(edits, unitId) ? edits[unitId] : kpi.unit ?? null;
    const unit = suffix ?? (typeof currentUnitValue === 'string' ? currentUnitValue : '');
    const beforeTarget = currentValueOf(draft, edits, itemId, String(kpi.target));
    const beforeUnit = typeof currentUnitValue === 'string' ? currentUnitValue : '';
    const before = `${beforeTarget}${beforeUnit}`;
    const after = `${target}${unit}`;
    if (before === after) return { message: `KPI「${kpi.label}」の目標値は、すでに${after}です。` };
    const nextEdits: Record<string, string | number> = { [itemId]: target };
    const changes: Stage4Change[] = [{ itemId, label: `KPI「${kpi.label}」の目標値`, before, after }];
    if (suffix && suffix !== beforeUnit) {
      nextEdits[unitId] = suffix;
      changes.push({ itemId: unitId, label: `KPI「${kpi.label}」の単位`, before: beforeUnit, after: suffix });
    }
    return { changes, edits: nextEdits };
  }
  if (intent.kind === 'kpi-field') {
    const kpis = draft.section3?.kpis ?? [];
    const hit = matchAction(kpis.map((k, i) => ({ order: i + 1, title: k.label, kpi: k })), intent.kpiHint);
    if (!hit) return { message: 'KPIがまだありません。計画書のKPIを作ってから、もう一度指示してください。' };
    const fieldLabel = intent.field === 'due' ? '判定時期' : '担当';
    if ('ambiguous' in hit) return { message: `どのKPIの${fieldLabel}か教えてください：${hit.ambiguous.join('、')}` };
    const kpi = hit.kpi;
    const itemId = `kpi:${kpi.key}:${intent.field}`;
    const fallback = intent.field === 'due' ? kpi.due ?? '' : kpi.owner ?? '';
    const before = currentValueOf(draft, edits, itemId, fallback);
    let after = intent.value;
    if (intent.field === 'due') {
      const dueYm = dueYmFrom(intent.value, now);
      if (!dueYm) return { message: 'KPIの判定時期を読み取れません。「来年3月末」のように年と月を入れてください。' };
      const monthOnly = monthOnlyClarifyOf(intent.value, dueYm);
      if (monthOnly) return { message: monthOnly };
      after = dueYm;
    }
    if (before === after) return { message: `KPI「${kpi.label}」の${fieldLabel}は、すでに${after}です。` };
    return {
      changes: [{ itemId, label: `KPI「${kpi.label}」の${fieldLabel}`, before, after }],
      edits: { [itemId]: after },
    };
  }
  const actions = actionsOf(draft);
  const hit = matchAction(actions, intent.actionHint);
  if (!hit) return { message: '実施事項がまだありません。計画書の実施事項を作ってから、もう一度指示してください。' };
  if ('ambiguous' in hit) {
    const field = intent.kind === 'action-field'
      ? intent.field === 'owner' ? '担当' : intent.field === 'content' ? '主な内容' : intent.field === 'deliverable' ? '成果物' : '完了条件'
      : intent.kind === 'action-title' ? '名称' : '期限';
    return { message: `どの実施事項の${field}か教えてください：${hit.ambiguous.join('、')}` };
  }
  if (intent.kind === 'action-title') {
    const itemId = `action:${hit.order}:title`;
    const before = currentValueOf(draft, edits, itemId, hit.title);
    if (before === intent.title) return { message: `実施事項「${hit.title}」は、すでに同じ名称です。` };
    return {
      changes: [{ itemId, label: `実施事項「${hit.title}」の名称`, before, after: intent.title }],
      edits: { [itemId]: intent.title },
    };
  }
  if (intent.kind === 'action-field') {
    const keySuffix = intent.field === 'owner' ? 'owner' : intent.field === 'content' ? 'content' : intent.field === 'deliverable' ? 'deliverable' : 'exit';
    const itemId = `action:${hit.order}:${keySuffix}`;
    const fallback = intent.field === 'owner' ? hit.ownerRole : intent.field === 'content' ? hit.content : intent.field === 'deliverable' ? hit.deliverable : hit.exitCondition;
    const before = currentValueOf(draft, edits, itemId, fallback);
    const fieldLabel = intent.field === 'owner' ? '担当' : intent.field === 'content' ? '主な内容' : intent.field === 'deliverable' ? '成果物' : '完了条件';
    if (before === intent.value) return { message: `${fieldLabel}は、すでに同じ内容です。` };
    return {
      changes: [{ itemId, label: `実施事項「${hit.title}」の${fieldLabel}`, before, after: intent.value }],
      edits: { [itemId]: intent.value },
    };
  }
  const dueYm = dueYmFrom(intent.dueText, now);
  if (!dueYm) return { message: '期限を読み取れませんでした。「来年3月末」のように年と月を入れてください。' };
  const monthOnly = monthOnlyClarifyOf(intent.dueText, dueYm);
  if (monthOnly) return { message: monthOnly };
  const itemId = `action:${hit.order}:due`;
  const before = currentValueOf(draft, edits, itemId, hit.dueYm);
  if (before === dueYm) return { message: `実施事項「${hit.title}」の期限は、すでに${dueYm}です。` };
  return {
    changes: [{ itemId, label: `実施事項「${hit.title}」の期限`, before, after: dueYm }],
    edits: { [itemId]: dueYm },
  };
}

/** 指示を、計画書の変更案・採用・保存などの結果にする。保存はしない（承認はカードで行う） */
export async function requestStage4(args: {
  intent: Stage4Intent;
  text: string;
  companyId: string;
  strategyId: string;
  actor: PlanDocActor;
  projects: Stage4ProjectRef[];
  excludedTitles: string[];
  selectedProjectId: string | null;
  contextTitle: string | null;
  now: Date;
  pathnameNow: string;
  hasPendingStage4: boolean;
}): Promise<Stage4Result> {
  const { intent } = args;
  if (intent.kind === 'save') {
    return {
      kind: 'message',
      text: args.hasPendingStage4
        ? '入力案の内容を確かめて、表示された「承認して保存」を押してください。承認するまで保存されません。'
        : '保存する変更案がありません。先に「目的に〇〇を追加して」などと指示してください。',
    };
  }
  const squashed = args.text.replace(/[\s　]+/g, '');
  const excluded = args.excludedTitles.find((t) => t && squashed.includes(t.replace(/[\s　]+/g, '')));
  if (excluded) {
    return { kind: 'message', text: `「${excluded}」は中止・除外されているため、操作の対象にできません。` };
  }
  const project = pickProject(args.text, args.projects, args.selectedProjectId, args.contextTitle);
  if (!project) {
    return { kind: 'message', text: 'どの施策の実行計画書か教えてください（施策の名前を含めて指示してください）。' };
  }
  const key: PlanDocKey = { companyId: args.companyId, strategyId: args.strategyId, projectId: project.projectId };
  const href = stage4PlanHref(project);

  if (intent.kind === 'generate') {
    const r = await planOps().generate(key);
    if (r.status === 'CREATED' || r.status === 'EXISTS') {
      const view = stage4ViewNote('STAGE4の画面で内容を確認し、修正できます。', 'この環境では計画書の画面が有効でないため、内容の確認と修正はできません。');
      return {
        kind: 'navigate',
        href,
        text:
          r.status === 'CREATED'
            ? `「${project.title}」の実行計画書の原案を作りました。まだ保存された計画ではありません。${view}`
            : `「${project.title}」の実行計画書は、すでにあります。${view}`,
      };
    }
    if (r.status === 'INVALID') {
      return { kind: 'message', text: `実行計画書の原案を作るための条件がそろっていません：${r.messages.join('、')}` };
    }
    if (r.status === 'MODEL_FAILED') return { kind: 'message', text: GENERATE_MESSAGE.MODEL_FAILED };
    if (r.status === 'UNAVAILABLE') return { kind: 'message', text: r.message || GENERATE_MESSAGE.UNAVAILABLE };
    return { kind: 'message', text: GENERATE_MESSAGE[r.status] ?? GENERATE_MESSAGE.FAILED };
  }

  const loaded = await planStore().load(args.actor, key);
  if (loaded.status === 'NONE') {
    return { kind: 'message', text: `「${project.title}」の実行計画書はまだありません。「実行計画書を作って」と頼んでから、もう一度指示してください。` };
  }
  if (loaded.status !== 'FOUND') {
    return { kind: 'message', text: '実行計画書を読み込めませんでした。時間をおいて再度お試しください。' };
  }
  if (intent.kind === 'adopt') {
    if (loaded.record.adoption) {
      return { kind: 'message', text: `「${project.title}」の実行計画書は、すでに採用されています。` };
    }
    const check = await planOps().transition(key, loaded.record.version, 'CHECK_ADOPT');
    if (check.status === 'BLOCKED') {
      return { kind: 'message', text: `「${project.title}」の実行計画書は、まだ採用できません：${check.blockers.join('、')}` };
    }
    if (check.status !== 'OK') {
      return { kind: 'message', text: '採用の可否を確かめられませんでした。画面を読み直して、もう一度お試しください。' };
    }
    return {
      kind: 'proposal',
      proposal: {
        kind: 'stage4.adopt',
        pathname: '/okr',
        companyId: args.companyId,
        strategyId: args.strategyId,
        projectId: project.projectId,
        departmentName: project.departmentName,
        projectTitle: project.title,
        expectedVersion: loaded.record.version,
      },
    };
  }
  const built = changesFor(intent, loaded.record, args.now);
  if ('message' in built) return { kind: 'message', text: built.message };
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage4.plan',
      pathname: '/okr',
      companyId: args.companyId,
      strategyId: args.strategyId,
      projectId: project.projectId,
      departmentName: project.departmentName,
      projectTitle: project.title,
      expectedVersion: loaded.record.version,
      changes: built.changes,
      edits: built.edits,
    },
  };
}

/** 施策の一覧（番号が付いていて、中止・除外されていないもの） */
export function stage4ProjectRefs(departments: unknown): Stage4ProjectRef[] {
  const out: Stage4ProjectRef[] = [];
  for (const d of (departments as Array<{ name?: unknown; projects?: unknown }> | undefined) ?? []) {
    for (const p of (Array.isArray(d.projects) ? d.projects : []) as Array<Record<string, unknown>>) {
      const projectId = stableIdOf(p);
      const title = String(p.title ?? '').trim();
      if (projectId && title && isProjectActive(p)) out.push({ departmentName: String(d.name ?? ''), projectId, title });
    }
  }
  return out;
}

/** 中止・除外済みの施策の名前（操作の対象から外し、指示に含まれていたら案内する） */
export function stage4ExcludedTitles(departments: unknown): string[] {
  const out: string[] = [];
  for (const d of (departments as Array<{ projects?: unknown }> | undefined) ?? []) {
    for (const p of (Array.isArray(d.projects) ? d.projects : []) as Array<Record<string, unknown>>) {
      const title = String(p.title ?? '').trim();
      if (title && !isProjectActive(p)) out.push(title);
    }
  }
  return out;
}
