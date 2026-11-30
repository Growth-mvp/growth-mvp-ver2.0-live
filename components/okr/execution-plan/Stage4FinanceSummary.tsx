import type { FinanceEffectResult } from '@/lib/financeEffect';
import {
  FINANCE_DISPLAY_STATE_LABEL,
  financeItemsOf,
  type FinanceAnswersByKind,
  type FinanceEffectDraft,
  type FinanceItem,
  type FinanceOverlapOf,
} from '@/lib/stage4/planView/financeBridge';
import { checkInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import { formatManYen } from '@/lib/stage4/planView/moneyInput';
import type { ExecutionHumanInvestment, FinanceEffect } from '@/types/strategy';

const KIND_TITLE = { REVENUE_UP: '売上増加', COST_REDUCTION: 'コスト削減', COST_INCREASE: '追加費用' } as const;

/* 効果の金額を、単位つきの文にする。一回限りは総額、月額・年額は年額として表す（混同しない） */
function valueOf(item: FinanceItem | undefined, annual: number | undefined, total: number | undefined): string {
  if (!item || !item.effect) return '未入力';
  if (item.effect.amountBasis === 'TOTAL') return total === undefined ? '未算定' : `${formatManYen(total)}（一回限り・総額）`;
  return annual === undefined ? '未算定' : `${formatManYen(annual)}（年額）`;
}

function operatingOf(item: FinanceItem | undefined, r: FinanceEffectResult | undefined): string {
  if (!item || !item.effect || !r) return '未入力';
  return valueOf(item, r.annualOperatingEffectYen, r.oneTimeOperatingEffectYen);
}

/* 必要設備投資額：設備投資（CAPEX）の一時支出の合計。継続支出は期間と金額基準で計上するため件数で示す（営業利益とは合算しない） */
function capexOf(saved: ExecutionHumanInvestment[], rows: InvestmentRowDraft[]): { total: number; count: number; recurring: number; unsaved: number } {
  let total = 0;
  let count = 0;
  let recurring = 0;
  let unsaved = 0;
  for (const r of saved) {
    if (r.spend?.category !== 'CAPEX') continue;
    if (r.spend.recurrence === 'ONE_TIME') {
      total += r.amount ?? 0;
      count += 1;
    } else {
      recurring += 1;
    }
  }
  for (const row of rows) {
    const check = checkInvestmentRow(row);
    if (!check.ok || check.record.spend?.category !== 'CAPEX') continue;
    unsaved += 1;
    if (check.record.spend.recurrence === 'ONE_TIME') {
      total += check.record.amount ?? 0;
      count += 1;
    } else {
      recurring += 1;
    }
  }
  return { total, count, recurring, unsaved };
}

/* ③ 財務効果の試算結果：既存の計算関数の結果を、入力内容に応じて表示する。保存と同じ式で、独自の計算は行わない */
export function Stage4FinanceSummary({
  drafts,
  saved,
  answers,
  overlapOf,
  projectHasCostIncrease = false,
  investments,
  rows,
}: {
  drafts: FinanceEffectDraft[];
  saved: FinanceEffect[];
  answers: FinanceAnswersByKind;
  overlapOf?: FinanceOverlapOf;
  projectHasCostIncrease?: boolean;
  investments: ExecutionHumanInvestment[];
  rows: InvestmentRowDraft[];
}) {
  const items = financeItemsOf({ drafts, saved, answers, overlapOf, projectHasCostIncrease });
  const revenue = items.find((i) => i.kind === 'REVENUE_UP');
  const cost = items.find((i) => i.kind === 'COST_REDUCTION');
  const addCost = items.find((i) => i.kind === 'COST_INCREASE');
  const capex = capexOf(investments, rows);
  const capexText =
    capex.count === 0 && capex.recurring === 0
      ? '未入力'
      : [
          capex.count > 0 ? `${formatManYen(capex.total)}（一時支出の合計）` : null,
          capex.recurring > 0 ? `継続支出${capex.recurring}件（期間と金額基準で計上）` : null,
          capex.unsaved > 0 ? `未保存${capex.unsaved}件を含む` : null,
        ]
          .filter(Boolean)
          .join('・');
  const withItems = [revenue, cost, addCost].filter((i): i is FinanceItem => !!i);

  return (
    <section aria-labelledby="stage4-finance-result" className="plan-impact-estimate plan-fin-section">
      <h3 id="stage4-finance-result" className="plan-h3">
        ③ 財務効果の試算結果
      </h3>
      <p className="plan-note">入力内容に応じて更新します。一回限りの効果と年額の効果は分けて表示し、営業利益と投資額は合算しません。</p>
      <dl className="plan-fin-metrics" aria-label="試算結果">
        <div className="plan-fin-metric">
          <dt>売上増加額</dt>
          <dd aria-label="売上増加額">{valueOf(revenue, revenue?.result?.annualRevenueYen, revenue?.result?.totalYen)}</dd>
        </div>
        <div className="plan-fin-metric">
          <dt>粗利益増加額</dt>
          <dd aria-label="粗利益増加額">{valueOf(revenue, revenue?.result?.annualGrossProfitYen, undefined)}</dd>
        </div>
        <div className="plan-fin-metric">
          <dt>コスト削減額</dt>
          <dd aria-label="コスト削減額">{valueOf(cost, cost?.result?.annualYen, cost?.result?.totalYen)}</dd>
        </div>
        <div className="plan-fin-metric">
          <dt>追加経費</dt>
          <dd aria-label="追加経費">{valueOf(addCost, addCost?.result?.annualYen, addCost?.result?.totalYen)}</dd>
        </div>
        <div className="plan-fin-metric plan-fin-metric-wide">
          <dt>営業利益への貢献額</dt>
          <dd aria-label="営業利益への貢献額">
            <ul className="plan-fin-op">
              <li>売上増加：{operatingOf(revenue, revenue?.result)}</li>
              <li>コスト削減：{operatingOf(cost, cost?.result)}</li>
              <li>追加経費：{operatingOf(addCost, addCost?.result)}</li>
            </ul>
          </dd>
        </div>
        <div className="plan-fin-metric plan-fin-metric-wide">
          <dt>必要設備投資額</dt>
          <dd aria-label="必要設備投資額">{capexText}</dd>
        </div>
      </dl>
      <ul className="plan-fin-states" aria-label="財務効果の状態">
        {withItems.map((item) => (
          <li key={item.kind}>
            {KIND_TITLE[item.kind as keyof typeof KIND_TITLE] ?? item.label}：{FINANCE_DISPLAY_STATE_LABEL[item.state]}
          </li>
        ))}
      </ul>
    </section>
  );
}
