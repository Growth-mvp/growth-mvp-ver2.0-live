import { FINANCE_EFFECT_BASIS_LABEL, FINANCE_EFFECT_METHOD_LABEL } from '@/lib/financeEffect';
import { downloadPlanPdf } from '@/lib/plans/export/downloadPlanPdf';
import { displayColumnWeights, normalizeDisplayName, type PlanBlock, type PlanExportDocument, type PlanInline } from '@/lib/plans/export/planExportDocument';
import { buildDocModel, ymJa, type DocModel, type Edits } from '@/lib/stage4/planView/documentModel';
import type { FinanceLine } from '@/lib/stage4/planView/financeBridge';
import { formatManYen } from '@/lib/stage4/planView/moneyInput';
import type { ProjectPlanEffect, ProjectPlanFinance, ProjectPlanInvestment } from '@/lib/stage4/plan/projectPlanFinance';
import type { FinanceEffectProjectStatus } from '@/utils/stage6/financeEffectPlan';
import type { FinanceEffect, ExecutionHumanInvestment } from '@/types/strategy';

/* プロジェクト別の実行計画書（PDF）。STAGE4 の保存済み計画と、その時点の利用者の修正を正本として、画面と同じ章立て・項目名で作る。
 * 財務効果・投資額は、施策の保存済みデータを STAGE6 と同じ計算で出す。計画データは変えない（読み取りのみ）。
 * STAGE4とSTAGE5のモーダルで同じ関数を使う。 */

export type ProjectPlanPdfInput = {
  aiDraft: Record<string, unknown>;
  userEdits: Edits;
  startInfo?: { at: string; version: number } | null;
  finance: ProjectPlanFinance;
  companyName: string;
  generatedAt: string;
};

/* 句読点の重なりを一つにする（「。。」「、。」など） */
const tidy = (t: string) => t.replace(/、+。/g, '。').replace(/。{2,}/g, '。');
const dash = (t: string | null | undefined) => (t && t.trim() ? tidy(t) : '（記載なし）');
const runs = (t: string): PlanInline[] => [{ text: tidy(t) }];
const labeled = (label: string, value: string): PlanInline[] => [{ text: `${label}：`, bold: true }, { text: tidy(value) }];
const cell = (t: string): PlanInline[] => runs(t);
const subhead = (t: string): PlanBlock => ({ type: 'paragraph', runs: [{ text: t, bold: true }] });

const heading = (title: string): PlanBlock => ({ type: 'heading', level: 2, runs: runs(title) });
const paragraph = (r: PlanInline[]): PlanBlock => ({ type: 'paragraph', runs: r });
const note = (t: string): PlanBlock => ({ type: 'note', runs: runs(t) });
const bullets = (lines: string[]): PlanBlock => ({
  type: 'list',
  items: lines.map((t) => ({ level: 0, ordered: false, runs: runs(t) })),
});
/* 「未設定」「2026年12月」などの短い語が途中で割れない最小幅 */
const MIN_COLUMN_WEIGHT = 60;
const table = (header: string[], rows: string[][]): PlanBlock => {
  const headerRuns = header.map(cell);
  const rowRuns = rows.map((r) => r.map(cell));
  return {
    type: 'table',
    align: header.map(() => 'left' as const),
    header: headerRuns,
    rows: rowRuns,
    weights: displayColumnWeights({ header: headerRuns, rows: rowRuns }).map((w) => Math.max(w, MIN_COLUMN_WEIGHT)),
  };
};

/* 見出しと本文を一緒に次のページへ送るまとまり。短いものだけ分けずに送る（長い明細は途中で分けて、欠落させない） */
const KEEP_LIMIT = 700;
const textLength = (runsOf: PlanInline[]): number => runsOf.reduce((sum, r) => sum + r.text.length, 0);
const blockLength = (block: PlanBlock): number => {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
    case 'note':
      return textLength(block.runs);
    case 'list':
      return block.items.reduce((sum, item) => sum + textLength(item.runs), 0);
    case 'table':
      return block.header.reduce((sum, c) => sum + textLength(c), 0) + block.rows.reduce((sum, row) => sum + row.reduce((s, c) => s + textLength(c) + 12, 0), 0);
    case 'group':
      return block.blocks.reduce((sum, child) => sum + blockLength(child), 0);
    default:
      return 0;
  }
};
const keepTogether = (blocks: PlanBlock[]): PlanBlock => ({
  type: 'group',
  keep: blocks.reduce((sum, b) => sum + blockLength(b), 0) <= KEEP_LIMIT,
  blocks,
});

const checkLine = (c: { title: string; done: boolean }) => `${tidy(c.title).replace(/。$/, '')}：${c.done ? '確認済み' : '未確認'}`;

const dateJa = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString('ja-JP') : '';
};

/* 第1章：目的・背景（画面と同じ4つの項目名） */
function purposeBlocks(doc: DocModel): PlanBlock[] {
  return [
    heading('1. 目的・背景'),
    keepTogether([
      paragraph(labeled('このプロジェクトに取り組む理由', dash(doc.purpose.reason.text))),
      paragraph(labeled('解決する顧客の課題', dash(doc.purpose.problem.text))),
      paragraph(labeled('実現したい状態', dash(doc.purpose.state.text))),
      paragraph(labeled('会社の戦略との関係', dash(doc.purpose.strategy.text))),
    ]),
  ];
}

/* 第2章：目標・期待成果。顧客にとっての成果と自社にとっての成果を分け、KPIの見出しと表を一緒に送る */
function goalBlocks(doc: DocModel): PlanBlock[] {
  return [
    heading('2. 目標・期待成果'),
    paragraph(labeled('顧客にとっての成果', dash(doc.goals.customerOutcome.text))),
    paragraph(labeled('自社にとっての成果', dash(doc.impact.companyResult.text))),
    keepTogether([
      subhead('KPI・目標・期限・担当'),
      table(
        ['指標', '目標', '期限', '担当', '区分'],
        doc.goals.kpis.map((k) => [k.label, dash(k.target), dash(k.due), dash(k.owner), k.statusLabel]),
      ),
    ]),
  ];
}

/* 第3章：具体的な実施事項。実施事項ごとに、名称・期限・内容・担当と成果物・完了の条件をまとめて送る（最も重視する章） */
function actionBlocks(doc: DocModel): PlanBlock[] {
  const blocks: PlanBlock[] = [heading('3. 具体的な実施事項')];
  for (const a of doc.actions) {
    blocks.push(
      keepTogether([
        { type: 'heading', level: 3, runs: [{ text: `${a.no}. ${dash(a.title).replace(/。$/, '')}` }, { text: `（期限：${dash(a.due)}）` }] },
        paragraph(labeled('主な実施内容', dash(a.content))),
        paragraph([
          { text: '担当者：', bold: true },
          { text: tidy(dash(a.owner)) },
          { text: '　成果物：', bold: true },
          { text: tidy(dash(a.deliverable)) },
        ]),
        paragraph(labeled('完了の条件', dash(a.exitCondition))),
      ]),
    );
  }
  return blocks;
}

/* 実施時期は、実施事項の名称を繰り返さず、時期ごとの実施事項の番号で示す（第3章と重複させない） */
function scheduleRowsOf(doc: DocModel): string[][] {
  const byDue = new Map<string, number[]>();
  for (const a of doc.actions) byDue.set(a.due, [...(byDue.get(a.due) ?? []), a.no]);
  return [...byDue.entries()].map(([due, nos]) => [due, `実施事項 ${nos.join('、')}`]);
}

/* 第4章：推進体制（開始前の確認は第6章に置く） */
function organizationBlocks(doc: DocModel): PlanBlock[] {
  const blocks: PlanBlock[] = [heading('4. 推進体制'), paragraph(labeled('実行責任者', dash(doc.responsible.text)))];
  if (doc.organization.roles.length > 0) {
    blocks.push(keepTogether([subhead('協力する部門と役割'), table(['担当部門', '役割'], doc.organization.roles.map((r) => [r.unit, r.role]))]));
  }
  const schedule = scheduleRowsOf(doc);
  if (schedule.length > 0) {
    blocks.push(keepTogether([subhead('主要な実施時期'), table(['時期', '実施事項'], schedule)]));
  }
  return blocks;
}

/* STAGE6への反映の状態。画面の状態名と同じ言葉で、未算定・未登録・計上保留・反映済みを区別する */
const STAGE6_TEXT: Record<FinanceEffectProjectStatus, (reason: string | null) => string> = {
  REFLECTED: () => 'STAGE6反映済み',
  DRAFT: () => '保存済み（未確認のため、STAGE6の正式な試算には未反映）',
  HELD: (r) => `計上保留（STAGE6には未反映${r ? `・${r}` : ''}）`,
  INCOMPLETE: () => '未算定（STAGE6には未反映）',
  NOT_FINANCIAL: () => '財務換算しない（STAGE6の試算には含めない）',
  NOT_SET: () => '未登録',
};

const AMOUNT_LABEL: Record<FinanceEffect['kind'], string> = {
  REVENUE_UP: '売上増加額',
  COST_REDUCTION: 'コスト削減額',
  COST_INCREASE: '追加費用',
  NOT_FINANCIAL: '財務換算しない',
};

const KIND_TITLE: Record<FinanceEffect['kind'], string> = {
  REVENUE_UP: '売上増加',
  COST_REDUCTION: 'コスト削減',
  COST_INCREASE: '追加費用',
  NOT_FINANCIAL: '財務換算しない',
};

/* 金額は万円で表す。一回限りは総額、月額は月額と年額換算、年額は年額と、単位を分けて示す */
function amountText({ effect, result }: ProjectPlanEffect): string {
  if (result.status === 'INCOMPLETE') return `未算定（${result.missing.join('、')}が未入力）`;
  const draft = result.status === 'DRAFT' ? '（未確認の入力）' : '';
  if (effect.amountBasis === 'TOTAL') {
    return result.totalYen === undefined ? '未算定' : `${formatManYen(result.totalYen)}（一回限り・総額）${draft}`;
  }
  if (result.annualYen === undefined) return '未算定';
  if (effect.amountBasis === 'MONTHLY' && result.monthlyYen !== undefined) {
    return `${formatManYen(result.monthlyYen)}（月額）・年額換算 ${formatManYen(result.annualYen)}${draft}`;
  }
  return `${formatManYen(result.annualYen)}（年額）${draft}`;
}

function operatingText({ effect, result }: ProjectPlanEffect): string {
  const value = effect.amountBasis === 'TOTAL' ? result.oneTimeOperatingEffectYen : result.annualOperatingEffectYen;
  if (result.status === 'INCOMPLETE' || value === undefined) {
    return effect.kind === 'REVENUE_UP' ? '未算定（営業利益の増分、または原価率・追加販売管理費等が未入力）' : '未算定';
  }
  return `${formatManYen(value)}（${effect.amountBasis === 'TOTAL' ? '一回限り' : '年額'}）`;
}

function periodText(effect: FinanceEffect): string {
  if (!effect.startYm) return '未設定';
  if (effect.amountBasis === 'TOTAL') return `${ymJa(effect.startYm)}（一回限り）`;
  return `${ymJa(effect.startYm)}〜${effect.endYm ? ymJa(effect.endYm) : '終了未設定（後の年度まで計上）'}`;
}

/* 計算式は、入力の値をそのまま示す（金額は万円、単価は円）。計算の結果は既存の計算を使う */
function formulaText(effect: FinanceEffect): string | null {
  if (effect.method === 'DIRECT_AMOUNT' && effect.directAmountYen !== undefined) return `直接入力 ${formatManYen(effect.directAmountYen)}`;
  if (effect.method === 'FUNNEL' && effect.meetingsPerPeriod !== undefined && effect.winRatePct !== undefined && effect.averageDealYen !== undefined) {
    return `${effect.meetingsPerPeriod}件 × ${effect.winRatePct}% × ${formatManYen(effect.averageDealYen)}`;
  }
  if (effect.method === 'QUANTITY_UNIT_PRICE' && effect.quantity !== undefined && effect.unitPriceYen !== undefined) {
    return `${effect.quantity}（数量）× ${effect.unitPriceYen.toLocaleString('ja-JP')}円（単価）`;
  }
  return null;
}

function effectRows(item: ProjectPlanEffect): string[][] {
  const { effect, result, stage6 } = item;
  const stage6Text = STAGE6_TEXT[stage6.status](stage6.reason);
  if (effect.kind === 'NOT_FINANCIAL') {
    return [
      ['区分', KIND_TITLE[effect.kind]],
      ['算定根拠', dash(effect.sourceNote)],
      ['状態', stage6Text],
    ];
  }
  const rows: string[][] = [[AMOUNT_LABEL[effect.kind], amountText(item)]];
  if (effect.kind === 'REVENUE_UP' && result.annualGrossProfitYen !== undefined) {
    rows.push(['粗利益増加額（参考）', `${formatManYen(result.annualGrossProfitYen)}（年額・営業利益には含めない）`]);
  }
  rows.push(
    ['営業利益への効果', operatingText(item)],
    ['効果の発生期間', periodText(effect)],
    ['算定根拠', `${dash(effect.sourceNote)}${formulaText(effect) ? `（計算式：${formulaText(effect)}）` : ''}`],
    ['状態', stage6Text],
  );
  return rows;
}

function effectBlocks(item: ProjectPlanEffect): PlanBlock[] {
  const method = item.effect.method ? FINANCE_EFFECT_METHOD_LABEL[item.effect.method] : '算定方法未設定';
  return [subhead(`${KIND_TITLE[item.effect.kind]}（${method}）`), table(['項目', '内容'], effectRows(item))];
}

const RELATION_TEXT: Record<NonNullable<NonNullable<ExecutionHumanInvestment['spend']>['opexRelation']>, string> = {
  IN_PLAN: '営業利益に含まれる',
  NOT_IN_PLAN: '営業利益に含まれない',
  SAME_AS_ADD_COST: '追加費用と同一',
  DIFFERENT_FROM_ADD_COST: '追加費用とは別',
};

/* 追加経費の扱い。追加費用と同じ費用は、追加費用に含めて計上済みとし、二重に差し引かない */
function investmentStageText({ record, opex }: ProjectPlanInvestment): string {
  if (record.spend?.category !== 'OPEX') return '投資CFに計上（支出年度）';
  switch (opex?.status) {
    case 'DEDUCTED':
      return '営業利益から差し引く（STAGE6）';
    case 'HELD':
      return `保留のため未反映${opex.reason ? `：${opex.reason}` : ''}`;
    case 'NOT_DEDUCTED':
      if (record.spend.opexRelation === 'SAME_AS_ADD_COST') return '追加費用に含めて計上済み（二重に差し引かない）';
      if (record.spend.opexRelation === undefined) return '営業利益との関係が未確認のため、差し引かない';
      return '営業利益に含まれるため差し引かない';
    case 'NOT_READY':
      return `未確定のため計画に含めない${opex.reason ? `：${opex.reason}` : ''}`;
    default:
      return '未判定';
  }
}

function investmentRow(item: ProjectPlanInvestment): string[] {
  const { record } = item;
  const spend = record.spend;
  const isOpex = spend?.category === 'OPEX';
  const category = isOpex
    ? `追加経費（OPEX）・${spend?.opexRelation ? RELATION_TEXT[spend.opexRelation] : '営業利益との関係未回答'}`
    : '設備投資（CAPEX）';
  const basis = spend?.recurrence === 'ONE_TIME' ? '一回限り（総額）' : spend?.amountBasis ? FINANCE_EFFECT_BASIS_LABEL[spend.amountBasis] : '金額の単位未設定';
  const amount = record.amount !== undefined ? `${formatManYen(record.amount)}・${basis}` : '未入力';
  const timing =
    spend?.recurrence === 'ONE_TIME' ? `${ymJa(spend.paymentYm)}に一時支出` : `${ymJa(spend?.startYm)}〜${ymJa(spend?.endYm)}`;
  return [dash(record.name), category, amount, timing, investmentStageText(item)];
}

/* 必要設備投資額：設備投資（CAPEX）の一時支出の合計。継続支出は件数で示す（営業利益とは合算しない） */
function capexText(items: ProjectPlanInvestment[]): string {
  const capex = items.filter((i) => i.record.spend?.category !== 'OPEX');
  const oneTime = capex.filter((i) => i.record.spend?.recurrence === 'ONE_TIME');
  const recurring = capex.length - oneTime.length;
  if (capex.length === 0) return '未入力';
  const total = oneTime.reduce((sum, i) => sum + (i.record.amount ?? 0), 0);
  const parts = [oneTime.length > 0 ? `${formatManYen(total)}（一時支出の合計）` : null, recurring > 0 ? `継続支出${recurring}件（期間と金額基準で計上）` : null];
  return parts.filter(Boolean).join('・');
}

function investmentBlocks(items: ProjectPlanInvestment[]): PlanBlock[] {
  if (items.length === 0) return [subhead('必要投資額・追加経費'), note('投資・追加費用は登録されていません。')];
  return [
    subhead('必要投資額・追加経費'),
    table(['項目', '区分', '金額', '支出時期', 'STAGE6への反映'], items.map(investmentRow)),
    paragraph(labeled('必要設備投資額', capexText(items))),
  ];
}

/* 第5章：財務効果・必要投資額。効果ごとに、金額・期間・算定根拠・状態をまとめて送る */
function financeBlocks(finance: ProjectPlanFinance): PlanBlock[] {
  const blocks: PlanBlock[] = [heading('5. 財務効果・必要投資額')];
  if (finance.effects.length === 0) blocks.push(note('財務効果は登録されていません。'));
  for (const item of finance.effects) blocks.push(keepTogether(effectBlocks(item)));
  blocks.push(keepTogether(investmentBlocks(finance.investments)));
  return blocks;
}

/* 第6章：実行前の確認・リスク（開始前の確認事項をここに置く） */
function riskBlocks(doc: DocModel): PlanBlock[] {
  const risks = doc.impact.risks;
  const regulatory = doc.impact.regulatory;
  return [
    heading('6. 実行前の確認・リスク'),
    keepTogether([
      subhead('実行前に確認する事項'),
      doc.organization.beforeStart.length > 0 ? bullets(doc.organization.beforeStart.map(checkLine)) : note('実行前に確認する事項は登録されていません。'),
    ]),
    keepTogether([
      subhead('重要なリスクと対策'),
      risks.length > 0
        ? table(['リスク', '対策', '確認時期'], risks.map((r) => [dash(r.risk), dash(r.countermeasure), r.by]))
        : note('重要なリスクは登録されていません。'),
    ]),
    keepTogether([
      subhead('法令・規制・安全上の確認事項'),
      regulatory.length > 0 ? bullets(regulatory.map(checkLine)) : note('該当する確認事項はありません。'),
    ]),
  ];
}

export function projectPlanExportDocument(input: ProjectPlanPdfInput): PlanExportDocument {
  const doc = buildDocModel(input.aiDraft, input.userEdits);
  const company = normalizeDisplayName(input.companyName) || '企業名未設定';
  const title = `${doc.projectTitle || '実行計画'}：実行計画書`;
  const started = input.startInfo ? `開始：${dateJa(input.startInfo.at)}（版 ${input.startInfo.version}）` : '未開始（草案）';
  return {
    title,
    subtitle: [company, `部門：${dash(doc.department)}`, `期間：${dash(doc.period)}`, started, `作成日：${dateJa(input.generatedAt)}`],
    theme: 'stage4',
    blocks: [
      ...purposeBlocks(doc),
      ...goalBlocks(doc),
      ...actionBlocks(doc),
      ...organizationBlocks(doc),
      ...financeBlocks(input.finance),
      ...riskBlocks(doc),
    ],
  };
}

/* 画面の計画書の財務効果の行。PDFと同じ金額の言葉を使い、金額が算定できない効果は「未算定」とする（金額は補わない） */
export function projectPlanFinanceLines(finance: ProjectPlanFinance): FinanceLine[] {
  return finance.effects.map((item) => {
    const title = KIND_TITLE[item.effect.kind];
    const status: FinanceLine['status'] = item.result.status === 'INCOMPLETE'
      ? 'NOT_CALCULATED'
      : item.stage6.status === 'REFLECTED' ? 'CONFIRMED' : 'AI_ESTIMATE';
    return {
      label: title,
      status,
      text: `${title}：${amountText(item)}。営業利益への効果：${operatingText(item)}。STAGE6：${STAGE6_TEXT[item.stage6.status](item.stage6.reason)}`,
      basis: item.effect.sourceNote ?? '',
    };
  });
}

/* 画面の計画書の投資・追加費用の表（PDFと同じ項目） */
export function projectPlanInvestmentTable(finance: ProjectPlanFinance): { header: string[]; rows: string[][] } {
  return { header: ['項目', '区分', '金額', '支出時期', 'STAGE6への反映'], rows: finance.investments.map(investmentRow) };
}

export async function downloadProjectPlanPdf(input: ProjectPlanPdfInput): Promise<void> {
  const doc = projectPlanExportDocument(input);
  const fileName = `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}.pdf`;
  await downloadPlanPdf(doc, fileName);
}
