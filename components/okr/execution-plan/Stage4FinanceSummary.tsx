import { computeFinanceEffect, type FinanceEffectResult } from '@/lib/financeEffect';
import {
  financeItemsOf,
  visibleEffectKindsOf,
  type FinanceAnswersByKind,
  type FinanceEffectDraft,
  type FinanceItem,
  type FinanceKindChoice,
  type FinanceOverlapOf,
} from '@/lib/stage4/planView/financeBridge';
import { checkInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import { formatManYen } from '@/lib/stage4/planView/moneyInput';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';

/* valueOf / operatingOf：効果の金額を、単位つきの文にする。一回限りは総額、月額・年額は年額として表す（混同しない） */
function valueOf(item: FinanceItem, annual: number | undefined, total: number | undefined): string {
  if (!item.effect) return '未入力';
  if (item.effect.amountBasis === 'TOTAL') return total === undefined ? '未算定' : `${formatManYen(total)}（一回限り・総額）`;
  return annual === undefined ? '未算定' : `${formatManYen(annual)}（年額）`;
}

export type CapexSummary = {
  /** 一時支出の合計（円）と件数 */
  oneTimeTotal: number;
  oneTimeCount: number;
  recurringCount: number;
  /** 未保存の行の件数（含めている） */
  unsavedCount: number;
  /** 未入力の行の件数（含めていない） */
  incompleteCount: number;
  /** 削除予定の件数（含めていない） */
  removedCount: number;
};

/* 必要設備投資額。画面の入力で、保存済みの明細を置き換え・削除予定を外して試算する（同じ明細を二重に数えない） */
export function capexOf(
  saved: ExecutionHumanInvestment[],
  rows: InvestmentRowDraft[],
  removeIds: readonly string[],
): CapexSummary {
  const out: CapexSummary = { oneTimeTotal: 0, oneTimeCount: 0, recurringCount: 0, unsavedCount: 0, incompleteCount: 0, removedCount: 0 };
  const savedIds = new Set(saved.map((r) => String(r.id)));
  const rowIds = new Set(rows.map((r) => r.recordId));
  const removed = new Set(removeIds);
  const count = (recurrence: string | undefined, amount: number | undefined) => {
    if (recurrence === 'ONE_TIME') {
      out.oneTimeTotal += amount ?? 0;
      out.oneTimeCount += 1;
    } else {
      out.recurringCount += 1;
    }
  };
  for (const record of saved) {
    if (record.spend?.category !== 'CAPEX') continue;
    const id = String(record.id);
    if (removed.has(id)) {
      out.removedCount += 1;
      continue;
    }
    if (rowIds.has(id)) continue;
    count(record.spend.recurrence, record.amount);
  }
  for (const row of rows) {
    if (row.category !== 'CAPEX') continue;
    const check = checkInvestmentRow(row);
    if (!check.ok) {
      out.incompleteCount += 1;
      continue;
    }
    if (!savedIds.has(row.recordId)) out.unsavedCount += 1;
    count(check.record.spend?.recurrence, check.record.amount);
  }
  return out;
}

function capexText(c: CapexSummary): string {
  const parts: string[] = [];
  if (c.oneTimeCount > 0) parts.push(`${formatManYen(c.oneTimeTotal)}（一時支出の合計）`);
  if (c.recurringCount > 0) parts.push(`継続支出${c.recurringCount}件（期間と金額基準で計上）`);
  if (c.unsavedCount > 0) parts.push(`未保存${c.unsavedCount}件を含む`);
  return parts.length > 0 ? parts.join('・') : '未入力';
}

/* ③ 財務効果の試算結果：入力した効果と設備投資に関係する結果だけを出す。金額は既存の計算関数の結果で、ここでは計算しない */
export function Stage4FinanceSummary({
  drafts,
  saved,
  answers,
  overlapOf,
  projectHasCostIncrease = false,
  investments,
  rows,
  pendingRemovals = [],
  choice = null,
}: {
  drafts: FinanceEffectDraft[];
  saved: FinanceEffect[];
  answers: FinanceAnswersByKind;
  overlapOf?: FinanceOverlapOf;
  projectHasCostIncrease?: boolean;
  investments: ExecutionHumanInvestment[];
  rows: InvestmentRowDraft[];
  pendingRemovals?: string[];
  choice?: FinanceKindChoice | null;
}) {
  const items = financeItemsOf({ drafts, saved, answers, overlapOf, projectHasCostIncrease });
  const visible = visibleEffectKindsOf({ choice, saved, answers });
  const find = (kind: FinanceEffectDraft['kind']) => items.find((i) => i.kind === kind);
  const revenue = find('REVENUE_UP');
  const cost = find('COST_REDUCTION');
  const addCost = find('COST_INCREASE');

  const showRevenue = !!revenue?.effect && visible.includes('REVENUE_UP');
  const showCost = !!cost?.effect && visible.includes('COST_REDUCTION');
  /* 追加費用は、入力か保存がある場合だけ（参考試算の値だけでは出さない） */
  const addCostEntered = !!addCost?.effect && (answers.COST_INCREASE !== undefined || saved.some((e) => e.kind === 'COST_INCREASE'));
  const capex = capexOf(investments, rows, pendingRemovals);
  const showCapex = capex.oneTimeCount + capex.recurringCount + capex.unsavedCount + capex.incompleteCount + capex.removedCount > 0;

  if (!showRevenue && !showCost && !addCostEntered && !showCapex) {
    return (
      <section aria-labelledby="stage4-finance-result" className="plan-impact-estimate plan-fin-section">
        <h3 id="stage4-finance-result" className="plan-h3">
          ③ 財務効果の試算結果
        </h3>
        <p className="plan-fin-note">①や②を入力すると、ここに試算結果が表示されます。</p>
      </section>
    );
  }

  const revenueResult = revenue?.effect && computeFinanceEffect(revenue.effect, {
    projectHasCostIncrease: projectHasCostIncrease || (addCostEntered && addCost?.reasons.length === 0),
  });
  const costAlreadyIncluded = revenue?.effect?.opIncomeIncludesAddCost === true &&
    revenue.effect.operatingIncomeEffectYen !== undefined;
  const annualOperating = revenueResult?.annualOperatingEffectYen;
  const oneTimeOperating = costAlreadyIncluded ? undefined : addCost?.result?.oneTimeOperatingEffectYen;
  const start = revenue?.effect?.startYm;
  const costMonth = addCost?.effect?.startYm;
  const monthIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5));
  const costInFirstYear = start && costMonth && costMonth >= start && monthIndex(costMonth) - monthIndex(start) < 12;
  const twelveMonths = start && revenue?.effect?.endYm && monthIndex(revenue.effect.endYm) - monthIndex(start) >= 11;
  const firstYearContribution = annualOperating !== undefined && oneTimeOperating !== undefined && costInFirstYear && twelveMonths
    ? annualOperating + oneTimeOperating : null;

  const opLines: { label: string; text: string }[] = [];
  if (showRevenue && revenue) opLines.push({ label: '売上増加', text: operatingText(revenue, revenueResult) });
  if (showCost && cost) opLines.push({ label: 'コスト削減', text: operatingText(cost, cost.result) });
  if (addCostEntered && addCost && !costAlreadyIncluded) opLines.push({ label: '追加費用', text: operatingText(addCost, addCost.result) });

  return (
    <section aria-labelledby="stage4-finance-result" className="plan-impact-estimate plan-fin-section">
      <h3 id="stage4-finance-result" className="plan-h3">
        ③ 財務効果の試算結果
      </h3>
      <dl className="plan-fin-metrics">
        {showRevenue && revenue && (
          <div className="plan-fin-metric">
            <dt>売上増加額</dt>
            <dd aria-label="売上増加額">{valueOf(revenue, revenue.result?.annualRevenueYen, revenue.result?.totalYen)}</dd>
          </div>
        )}
        {showRevenue && revenue && (
          <div className="plan-fin-metric">
            <dt>粗利益増加額</dt>
            <dd aria-label="粗利益増加額">{valueOf(revenue, revenue.result?.annualGrossProfitYen, revenue.result?.totalGrossProfitYen)}</dd>
          </div>
        )}
        {showCost && cost && (
          <div className="plan-fin-metric">
            <dt>コスト削減額</dt>
            <dd aria-label="コスト削減額">{valueOf(cost, cost.result?.annualYen, cost.result?.totalYen)}</dd>
          </div>
        )}
        {addCostEntered && addCost && (
          <div className="plan-fin-metric">
            <dt>追加費用</dt>
            <dd aria-label="追加費用">{valueOf(addCost, addCost.result?.annualYen, addCost.result?.totalYen)}</dd>
          </div>
        )}
        {opLines.length > 0 && (
          <div className="plan-fin-metric plan-fin-metric-wide">
            <dt>営業利益への効果</dt>
            <dd aria-label="営業利益への効果">
              {firstYearContribution !== null && (
                <p>最初の12か月の営業利益貢献額 {formatManYen(firstYearContribution)}（売上増加と一回限りの費用）</p>
              )}
              <ul className="plan-fin-op">
                {opLines.map((l) => (
                  <li key={l.label}>
                    {l.label}：{l.text}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
        {showCapex && (
          <div className="plan-fin-metric plan-fin-metric-wide">
            <dt>必要設備投資額</dt>
            <dd aria-label="必要設備投資額">{capexText(capex)}</dd>
            {capex.incompleteCount > 0 && <p className="plan-fin-note">未入力の設備投資{capex.incompleteCount}件は含めていません。</p>}
          </div>
        )}
      </dl>
    </section>
  );
}

function operatingText(item: FinanceItem, r: FinanceEffectResult | undefined): string {
  if (!item.effect) return '未入力';
  return valueOf(item, r?.annualOperatingEffectYen, r?.oneTimeOperatingEffectYen);
}
