import type { Department } from '@/types/strategy';
import { stage6PlanDepartments } from '@/lib/cascade/projectLifecycle';
import { FINANCE_EFFECT_BASIS_LABEL } from '@/lib/financeEffect';
import { financeActualMonthsOf, financeActualTotalsOf } from '@/lib/stage5/financeActualResults';
import { planActualProjectsOf } from '@/utils/stage6/planActualComparison';
import { currentFiscalYearOf, fiscalPeriodLabel, projectPerformanceTableOf } from '@/utils/stage6/performanceView';
import { fiscalYearOf, parseFiscalYearEndMonth } from '@/utils/stage6/investmentDemand';
import { buildFinanceEffectTrial } from '@/utils/stage6/financeEffectPlan';

const yen = (n: number | null | undefined) => n == null ? '—' : `${Math.round(n).toLocaleString('ja-JP')}円`;

export function isProjectFinanceQuestion(question: string): boolean {
  if (/財務実績|売上(?:高)?実績|営業利益|粗利|会計年度|按分|月割り|年度別計画|売上計画|達成率|実績累計/.test(question)
    && /施策|案件|プロジェクト|STAGE[456]|実績|年額|計画|按分|月割り|貢献|未算定|表示/.test(question)) return true;
  return /利益/.test(question) && /施策|案件|プロジェクト|計画|STAGE[456]/.test(question);
}

const REFERS_TO_VIEWED = /この(計画|プロジェクト|施策|案件|実行計画|画面)|ここ|今見て|閲覧中|表示中/;
const OWNED_CUE = /担当|私の|自分の|わたしの|私が|自分が/;
const CONVERSATION_CUE = /先ほど|さっき|その(計画|プロジェクト|施策|案件)/;

export function buildProjectFinanceBlock(input: {
  departments: Department[];
  fiscalYearEnd?: string;
  question: string;
  focusedProjectId?: string;
  conversationProjectId?: string;
  ownerUserId?: string;
  now: Date;
}): string {
  const endMonth = parseFiscalYearEndMonth(input.fiscalYearEnd);
  const currentYear = currentFiscalYearOf(input.now, endMonth);
  const departments = stage6PlanDepartments(input.departments) as Department[];
  const accountingMonth = endMonth ?? 12;
  const monthKey = String(accountingMonth);
  const projects = planActualProjectsOf(departments, monthKey);
  if (projects.length === 0) return '';
  const explicit = projects.filter((p) => input.question.includes(p.projectTitle));
  const focused = projects.filter((p) => departments[p.deptIndex].projects?.[p.projectIndex]?.id === input.focusedProjectId);
  const owned = input.ownerUserId
    ? projects.filter((p) => departments[p.deptIndex].projects?.[p.projectIndex]?.ownerUserId === input.ownerUserId)
    : [];
  const conversation = input.conversationProjectId ? projects.filter((p) => departments[p.deptIndex].projects?.[p.projectIndex]?.id === input.conversationProjectId) : [];
  const relevant = explicit.length ? explicit
    : conversation.length === 1 && CONVERSATION_CUE.test(input.question) ? conversation
    : focused.length === 1 && REFERS_TO_VIEWED.test(input.question) ? focused
    : owned.length && OWNED_CUE.test(input.question) ? owned
    : projects;
  const requestedYear = input.question.match(/(\d{4})年(?:度|\d{1,2}月期)/)?.[1];
  const selectedYear = requestedYear ? Number(requestedYear) : currentYear;
  const trial = selectedYear === null || endMonth === null ? null : buildFinanceEffectTrial({ departments, fiscalYearEnd: monthKey, fiscalYears: [selectedYear] });
  const tables = trial && selectedYear !== null ? (['REVENUE', 'OPERATING_INCOME'] as const).map((metric) => ({
    metric,
    table: projectPerformanceTableOf({
      metric, currentFiscalYear: selectedYear, fiscalYearEnd: monthKey, trialProjects: trial.projects, projects, departments,
    }),
  })) : [];
  const lines = [
    '【STAGE4–6 プロジェクトの増分財務計画・実績】',
    '売上と営業利益の計画・実績はプロジェクトの増分。STAGE1に登録した全社の会計実績と区別する。年額計画は決算月と効果発生期間で月割りし、一回限りの追加費用は開始月に計上する。参考値を確定実績や達成率に加えない。',
    '実績の変更は承認カードから保存する。粗利率は同じ対象月・定義の財務実績を参照し、KPIから推定しない。',
  ];
  if (endMonth === null) lines.push('決算月未設定。会計年度の比較は未算定。');
  if (/利益/.test(input.question) && !/営業利益|粗利|経常利益|純利益/.test(input.question)) {
    lines.push('質問の「利益」が営業利益・粗利益などのどれを指すか、質問から判断できない場合は、どの利益かを確認してから答える。');
  }
  for (const p of relevant.slice(0, 8)) {
    const months = financeActualMonthsOf(p.items);
    const total = financeActualTotalsOf(months);
    lines.push(`- ${p.deptName}／${p.projectTitle}｜全登録月の累計 売上 ${yen(total.revenueYen)}・営業利益 ${yen(total.operatingIncomeYen)}${total.operatingIncomplete ? '（一部未算定または参考月あり）' : ''}`);
    for (const item of p.items.slice(0, 8)) {
      const plan = item.plan.find((year) => year.fiscalYear === selectedYear);
      lines.push(`  ・${item.label}｜${item.planStateText}｜期間 ${item.periodText}` +
        (item.amountBasis && item.originalAmountYen !== undefined ? `｜元の計画 ${yen(item.originalAmountYen)}（${FINANCE_EFFECT_BASIS_LABEL[item.amountBasis]}）` : '') +
        (plan && endMonth !== null ? `｜${fiscalPeriodLabel(plan.fiscalYear, endMonth)} ${yen(plan.amountYen)}（${plan.months.length}か月分）` : '') +
        (item.planGrossMarginPct === undefined ? '' : `｜計画粗利率 ${item.planGrossMarginPct}%`));
    }
    if (selectedYear !== null && endMonth !== null) {
      for (const { metric, table } of tables) {
        const row = table.groups.find((g) => g.deptIndex === p.deptIndex)?.rows.find((r) => r.projectIndex === p.projectIndex);
        if (!row) continue;
        const achievement = row.achievement.pct === null ? row.achievement.text : `${row.achievement.pct.toFixed(1)}%${row.achievement.reference ? '（参考）' : ''}`;
        lines.push(`  ・${fiscalPeriodLabel(selectedYear, endMonth)} ${metric === 'REVENUE' ? '売上' : '営業利益貢献額'}｜年度計画 ${row.targetYen === null ? row.targetLabel : yen(row.targetYen)}｜実績累計 ${row.actualYen === null ? row.actualLabel : yen(row.actualYen)}${row.actualNote ? `（${row.actualNote}）` : ''}｜達成率 ${achievement}`);
      }
    }
    const requestedMonth = input.question.match(/(?:(\d{4})年)?(0?[1-9]|1[0-2])月(?!期)/);
    const displayed = months.filter((m) => {
      if (requestedMonth) return (!requestedMonth[1] || m.ym.startsWith(requestedMonth[1])) && m.ym.endsWith(`-${requestedMonth[2].padStart(2, '0')}`);
      return endMonth === null || selectedYear === null || fiscalYearOf(m.ym, endMonth) === selectedYear;
    });
    for (const m of displayed.slice(-12)) {
      const sale = p.items.find((i) => i.kind === 'REVENUE_UP')?.actuals.find((a) => a.ym === m.ym);
      lines.push(`  ・${m.ym} 売上 ${yen(m.revenueYen)}｜実績粗利率 ${sale?.grossMarginPct == null ? '未登録' : `${sale.grossMarginPct}%`}｜粗利益 ${yen(m.grossProfitYen)}｜営業利益 ${yen(m.operatingIncomeYen)}` +
        (m.referenceOperatingIncomeYen === null ? '' : `｜参考営業利益 ${yen(m.referenceOperatingIncomeYen)}（計画粗利率）`) +
        (m.missing.length ? `｜未確認 ${m.missing.join('、')}` : ''));
    }
  }
  const text = lines.join('\n');
  return text.length <= 5400 && relevant.length <= 8 ? text : `${text.slice(0, 5400)}\n（表示上限のため一部省略）`;
}
