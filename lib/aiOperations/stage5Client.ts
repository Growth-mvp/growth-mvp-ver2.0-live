'use client';

/* STAGE5：相談の「○月のKPI実績を○件で登録して」を、保存の前の入力案にする（保存はしない。承認カードで保存する）。 */
import { pickProject, stage4ProjectRefs } from '@/lib/aiOperations/stage4Client';
import { locateProject } from '@/lib/stage5/partialStrategyWrite';
import { actualMonthRefusal } from '@/lib/stage5/stoppedActuals';
import type { OperationProposal } from './instruction';
import { countKrsOf, yearOf, type Stage5KrIntent } from './stage5Kr';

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

export function requestStage5Kr(args: {
  intent: Stage5KrIntent;
  text: string;
  companyId: string;
  strategyId: string;
  departments: unknown;
  selectedProjectId: string | null;
  contextTitle: string | null;
  year: number;
}): Stage5KrResult {
  const message = (text: string): Stage5KrResult => ({ kind: 'message', text });
  const ref = pickProject(args.text, stage4ProjectRefs(args.departments), args.selectedProjectId, args.contextTitle);
  if (!ref) return message('どの案件の実績か教えてください（案件の名前を含めて指示してください）。');

  const loc = locateProject(Array.isArray(args.departments) ? args.departments : [], ref.projectId);
  if (!loc.ok) return message('案件を正式データで確認できませんでした。画面を再読み込みしてから、もう一度指示してください。');
  const depts = args.departments as Array<{ projects?: unknown[] }>;
  const project = depts[loc.di]?.projects?.[loc.pi] as { okrsV2?: unknown } | undefined;

  const ym = `${yearOf(args.intent.year, args.year)}-${String(args.intent.month).padStart(2, '0')}`;
  const refusal = actualMonthRefusal(project, ym);
  if (refusal) return message(refusal);

  const candidates = countKrsOf<StoredKr>(project?.okrsV2);
  if (candidates.length === 0) return message(`「${ref.title}」には、単位が「件」のKPIがありません。`);
  if (candidates.length > 1) {
    return message(`どのKPIの実績か教えてください：${candidates.map((k) => String(k.label ?? '')).join('、')}`);
  }

  const kr = candidates[0];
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
      unit: '件',
      asOf: ym,
      value: args.intent.value,
      beforeKey: krActualKeyOf(before),
      beforeValue: typeof before?.value === 'number' ? before.value : null,
      beforeAsOf: typeof before?.asOf === 'string' ? before.asOf : null,
    },
  };
}
