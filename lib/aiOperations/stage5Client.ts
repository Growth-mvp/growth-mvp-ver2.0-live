'use client';

/* STAGE5：相談の「○月のKPI実績を○件で登録して」を、保存の前の入力案にする（保存はしない。承認カードで保存する）。
 * 担当者・開始・中止の条件は、手入力と同じ判定（krActualPolicy）を使う。承認の前にサーバーでも同じ判定をする。 */
import { stage4ProjectRefs } from '@/lib/aiOperations/stage4Client';
import { resolveProjectTarget } from '@/lib/aiOperations/projectTarget';
import { krActualFactsForPlan } from '@/lib/stage5/krActualSave';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import {
  assigneeOf,
  KR_DENIAL_MESSAGE,
  krActualDenial,
  periodLabelOf,
  resolveActualYm,
  stopYmOf,
  type KrActor,
  type YearResolution,
} from '@/lib/stage5/krActualPolicy';
import { actualMonthRefusal } from '@/lib/stage5/stoppedActuals';
import type { OperationProposal } from './instruction';
import { matchingKrsOf, type Stage5KrIntent } from './stage5Kr';

/** 対象年月を、年を含めて画面に出す（例：2025年3月（2025-03））。取り違えを防ぐため、年は必ず示す */
export function monthLabelOf(ym: string): string {
  const [y, m] = ym.split('-');
  return `${Number(y)}年${Number(m)}月（${ym}）`;
}

export type Stage5KrResult =
  | { kind: 'message'; text: string }
  | { kind: 'proposal'; proposal: Extract<OperationProposal, { kind: 'stage5.kr' }> };

type StoredKr = { id: string; label?: unknown; unit?: unknown; actual?: { value?: unknown; asOf?: unknown } };

/** 実績の照合キー（値と基準日）。入力案を作った後に実績が変わったかを見る */
export function krActualKeyOf(actual: { value?: unknown; asOf?: unknown } | null | undefined): string {
  return `${actual?.value ?? ''}|${actual?.asOf ?? ''}`;
}

/** いまの画面の実績（承認の直前に、入力案の時点と同じかを見る） */
export function currentKrKey(departments: unknown, projectId: string, krId: string): string {
  const loc = locateProject(Array.isArray(departments) ? departments : [], projectId);
  if (!loc.ok) return '';
  const depts = departments as Array<{ projects?: unknown[] }>;
  const project = depts[loc.di]?.projects?.[loc.pi] as { okrsV2?: unknown } | undefined;
  const kr = (Array.isArray(project?.okrsV2) ? (project?.okrsV2 as StoredKr[]) : []).find((k) => k.id === krId);
  return krActualKeyOf(kr?.actual);
}

/** 年が決まらないときに、対象年だけを聞き返す文 */
function yearQuestionOf(title: string, month: number, res: Extract<YearResolution, { ok: false }>): string {
  const mm = `${month}月`;
  if (res.reason === 'no-period') {
    return `「${title}」の${mm}は、どの年の実績か決められません。対象年を教えてください（例：2027年${month}月）。`;
  }
  if (res.reason === 'outside') {
    return `「${title}」の対象期間（${periodLabelOf(res.period!)}）には${mm}がありません。対象年を教えてください（例：${res.period!.startYm.slice(0, 4)}年${month}月）。`;
  }
  return `「${title}」の対象期間（${periodLabelOf(res.period!)}）には${mm}が${res.years.map((y) => `${y}年`).join('と')}の2回あります。対象年を教えてください（例：${res.years[0]}年${month}月）。`;
}

export async function requestStage5Kr(args: {
  intent: Stage5KrIntent;
  text: string;
  companyId: string;
  strategyId: string;
  departments: unknown;
  selectedProjectId: string | null;
  contextTitle: string | null;
  conversationProjectId?: string | null;
  year: number;
  actor: KrActor;
}): Promise<Stage5KrResult> {
  const message = (text: string): Stage5KrResult => ({ kind: 'message', text });
  const ref = resolveProjectTarget({
    text: args.text,
    projects: stage4ProjectRefs(args.departments),
    viewedProjectId: args.selectedProjectId,
    viewedTitle: args.contextTitle,
    conversationProjectId: args.conversationProjectId,
    userId: args.actor.userId,
  });
  if (!ref) return message('どの案件の実績か教えてください（案件の名前を含めて指示してください）。');

  const loc = locateProject(Array.isArray(args.departments) ? args.departments : [], ref.projectId);
  if (!loc.ok) return message('案件を正式データで確認できませんでした。画面を再読み込みしてから、もう一度指示してください。');
  const depts = args.departments as Array<{ projects?: unknown[] }>;
  const project = depts[loc.di]?.projects?.[loc.pi] as { okrsV2?: unknown } | undefined;

  const facts = await krActualFactsForPlan({
    companyId: args.companyId,
    strategyId: args.strategyId,
    projectId: ref.projectId,
    actor: args.actor,
  });
  if (!facts.ok) return message('実行計画を確認できませんでした。時間をおいて、もう一度指示してください。');
  const base = { assigneeUserId: assigneeOf(project), started: facts.started, stopYm: stopYmOf(project) };

  // 担当者・開始は、対象年月が決まる前にも確かめる（年月を聞き返す前に、登録できない理由を示す）
  const early = krActualDenial(args.actor, base, '');
  if (early) return message(`「${ref.title}」の実績は登録できません。${KR_DENIAL_MESSAGE[early]}`);

  const resolved = resolveActualYm({ month: args.intent.month, year: args.intent.year, currentYear: args.year, period: facts.period });
  if (!resolved.ok) return message(yearQuestionOf(ref.title, args.intent.month, resolved));
  const ym = resolved.ym;

  const denial = krActualDenial(args.actor, base, ym);
  if (denial === 'after-stop') {
    return message(`「${ref.title}」は${monthLabelOf(stopYmOf(project) ?? ym)}に中止されているため、${monthLabelOf(ym)}の実績は登録できません。中止した月より後の実績は登録できません。`);
  }
  if (denial) return message(`「${ref.title}」の実績は登録できません。${KR_DENIAL_MESSAGE[denial]}`);

  const refusal = actualMonthRefusal(project, ym);
  if (refusal) return message(refusal);

  const candidates = matchingKrsOf<StoredKr>(project?.okrsV2, args.intent.unit);
  const unitCandidates = candidates;
  if (unitCandidates.length === 0) return message(`「${ref.title}」には単位が「${args.intent.unit}」のKPIがありません。登録できるKPIの名称と単位を確認してください。`);
  const named = args.intent.krLabel
    ? matchingKrsOf<StoredKr>(project?.okrsV2, args.intent.unit, args.intent.krLabel)
    : unitCandidates;
  if (named.length === 0) {
    return message(`「${args.intent.krLabel}」というKPIが見つかりません。登録できる候補：${unitCandidates.map((k) => `${String(k.label ?? '')}（${String(k.unit)}）`).join('、')}`);
  }
  if (named.length > 1) {
    return message(`どのKPIの実績か教えてください：${named.map((k) => `${String(k.label ?? '')}（${String(k.unit)}）`).join('、')}`);
  }

  const kr = named[0];
  const before = kr.actual ?? null;
  return {
    kind: 'proposal',
    proposal: {
      kind: 'stage5.kr',
      pathname: '/execution',
      companyId: args.companyId,
      strategyId: args.strategyId,
      projectId: ref.projectId,
      departmentName: ref.departmentName,
      projectTitle: ref.title,
      krId: kr.id,
      krLabel: String(kr.label ?? ''),
      unit: String(kr.unit),
      asOf: ym,
      value: args.intent.value,
      beforeKey: krActualKeyOf(before),
      beforeValue: typeof before?.value === 'number' ? before.value : null,
      beforeAsOf: typeof before?.asOf === 'string' ? before.asOf : null,
    },
  };
}
