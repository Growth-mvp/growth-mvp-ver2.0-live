/* STAGE6の参考シナリオ：STAGE4の計画書（草案・採用・実行開始）から、案件ごとの参考試算を作る。
 * 案件はIDで1対1に対応づける（別の案件の金額は流用しない）。合計は作らない（STAGE6の正式な計画・経路A・経路Bには加算しない）。 */
import { stableIdOf } from '@/lib/stage4/plan/projectResolver';
import { isProjectStopped } from '@/lib/cascade/projectLifecycle';
import { estimateProjectImpact, hypothesisOf, type ImpactEstimate } from './impactEstimate';
import { toDisplayPlan } from './adapter';
import type { SectionViews } from './types';
import { draftOfBundle } from './regenPreview';

type Json = Record<string, unknown>;

export type ScenarioRecord = {
  key: { projectId: string };
  status?: string;
  aiDraft: Json;
  userEdits: Record<string, unknown>;
  adopted: boolean;
  startInfo?: unknown | null;
};

export type ScenarioRow = {
  deptName: string;
  projectTitle: string;
  projectId: string;
  stateLabel: string;
  estimate: ImpactEstimate;
  overlapNote: string | null;
  /** STAGE4で登録した投資・追加費用明細の合計（円）。明細が無ければ null */
  registeredInvestYen: number | null;
  autoPilotFinance?: SectionViews[3]['blocks'][0]['effects'];
};

function registeredInvestYenOf(project: Json): number | null {
  const items = Array.isArray(project.executionHumanInvestments) ? (project.executionHumanInvestments as Json[]) : [];
  const amounts = items.map((x) => x.amount).filter((a): a is number => typeof a === 'number' && Number.isFinite(a));
  if (amounts.length === 0) return null;
  return amounts.reduce((s, a) => s + a, 0);
}

const OVERLAP_NOTE =
  'STAGE3の業績インパクトと同じ効果の可能性があるため、合計には含めていない（正式な反映は、財務効果の確認を経て行う）';

export function scenarioStateLabel(rec: Pick<ScenarioRecord, 'adopted' | 'startInfo'>): string {
  if (rec.startInfo) return '実行開始済み（STAGE5で追跡）';
  if (rec.adopted) return '採用済み（正式な計画には未反映）';
  return '草案（未採用）';
}

export function scenarioRowsOf(args: { departments: unknown; records: ScenarioRecord[] }): ScenarioRow[] {
  const byProject = new Map<string, ScenarioRecord>();
  for (const rec of args.records) {
    if ((rec.status ?? 'DRAFT') !== 'DRAFT') continue;
    byProject.set(rec.key.projectId, rec);
  }
  const rows: ScenarioRow[] = [];
  const departments = Array.isArray(args.departments) ? (args.departments as Json[]) : [];
  for (const dept of departments) {
    const projects = Array.isArray(dept.projects) ? (dept.projects as Json[]) : [];
    for (const project of projects) {
      if (isProjectStopped(project)) continue;
      const id = stableIdOf(project);
      const rec = id ? byProject.get(id) : undefined;
      if (!id || !rec) continue;
      const raw = draftOfBundle(rec.aiDraft);
      const section4 = (raw?.section4 ?? (rec.aiDraft.plan as Json | undefined)?.section4) as Json | undefined;
      const hasAutoPilotFinance = rec.aiDraft.autoPilotFinanceVersion === 1;
      const autoPilotFinance = hasAutoPilotFinance
        ? (toDisplayPlan(rec.aiDraft, rec.userEdits).sections as SectionViews)[3].blocks[0].effects
        : undefined;
      const estimate = estimateProjectImpact(project, {
        edits: rec.userEdits,
        hypothesis: hasAutoPilotFinance ? undefined : hypothesisOf(section4?.financeItems),
      });
      const hasStage3Impact = project.impactRevenueMJPY !== undefined || project.impactOpIncomeMJPY !== undefined;
      rows.push({
        deptName: typeof dept.name === 'string' ? dept.name : '',
        projectTitle: typeof project.title === 'string' ? project.title : '',
        projectId: id,
        stateLabel: scenarioStateLabel(rec),
        estimate,
        overlapNote: hasStage3Impact ? OVERLAP_NOTE : null,
        registeredInvestYen: registeredInvestYenOf(project),
        ...(autoPilotFinance ? { autoPilotFinance } : {}),
      });
    }
  }
  return rows;
}
