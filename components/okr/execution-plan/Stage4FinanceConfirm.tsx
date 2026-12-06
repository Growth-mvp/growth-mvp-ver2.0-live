import { useId, useState } from 'react';
import {
  applyFinanceAnswers,
  financeConfirmContext,
  financeItemsOf,
  financeKindChoiceOf,
  FINANCE_DISPLAY_STATE_LABEL,
  initialFinanceAnswers,
  periodOutsidePlanNote,
  visibleEffectKindsOf,
  type FinanceAnswers,
  type FinanceAnswersByKind,
  type FinanceEffectDraft,
  type FinanceItem,
  type FinanceKindChoice,
  type FinanceOverlapOf,
  type PlanPeriod,
} from '@/lib/stage4/planView/financeBridge';
import { computeFinanceEffect, FINANCE_EFFECT_BASIS_LABEL } from '@/lib/financeEffect';
import { formatYenScaled } from '@/utils/yenScale';
import type { FinanceEffect, SpendAmountBasis } from '@/types/strategy';
import { ManYenField } from './ManYenField';

const BASES: SpendAmountBasis[] = ['TOTAL', 'MONTHLY', 'ANNUAL'];
const BASIS_SHORT: Record<SpendAmountBasis, string> = { TOTAL: '一回限り', MONTHLY: '月額', ANNUAL: '年額' };
const basisShortOf = (basis: SpendAmountBasis | undefined): string => (basis ? BASIS_SHORT[basis] : '基準は未選択');

const amountText = (yen: number | undefined): string => (yen === undefined ? '未入力' : formatYenScaled(yen));

const numberOrUndefined = (text: string): number | undefined => {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

const KIND_CHOICES: { value: FinanceKindChoice; label: string }[] = [
  { value: 'REVENUE', label: '売上増加' },
  { value: 'COST', label: 'コスト削減' },
  { value: 'BOTH', label: '売上増加・コスト削減' },
  { value: 'NONE', label: '現時点では算定しない' },
];

const KIND_TITLE: Record<FinanceEffectDraft['kind'], string> = {
  REVENUE_UP: '売上増加',
  COST_REDUCTION: 'コスト削減',
  COST_INCREASE: '追加費用',
};

function formulaOf(e: FinanceEffect): string {
  if (e.kind === 'REVENUE_UP' && e.method === 'QUANTITY_UNIT_PRICE') {
    return `${e.quantity ?? '未入力'}件（月額）× ${amountText(e.unitPriceYen)}`;
  }
  if (e.kind === 'REVENUE_UP' && e.method === 'FUNNEL') {
    return `${e.meetingsPerPeriod ?? '未入力'}社 × ${e.winRatePct ?? '未入力'}% × ${amountText(e.averageDealYen)}`;
  }
  return amountText(e.directAmountYen);
}

const isOverlapReason = (reason: string): boolean => reason.includes('重複');

/* ②の追加費用の要約。年間の利益改善額の計算に使う（一回限りは年額に換算しない） */
export type AddCostView = {
  entered: boolean;
  oneTime: boolean;
  /** 年額（発生頻度と開始年月がそろったときだけ） */
  annualYen?: number;
};

export function addCostViewOf(drafts: FinanceEffectDraft[], saved: FinanceEffect[], answers: FinanceAnswersByKind): AddCostView {
  const draft = drafts.find((d) => d.kind === 'COST_INCREASE');
  if (!draft) return { entered: false, oneTime: false };
  const savedOne = saved.find((e) => e.kind === 'COST_INCREASE');
  const candidate = applyFinanceAnswers(draft, answers.COST_INCREASE ?? initialFinanceAnswers(draft, savedOne));
  const entered = candidate.directAmountYen !== undefined;
  const oneTime = candidate.amountBasis === 'TOTAL';
  if (candidate.costIncludedInGrossProfit) return { entered: false, oneTime };
  return { entered, oneTime, annualYen: entered && !oneTime ? computeFinanceEffect(candidate).annualYen : undefined };
}

/* 状態は一箇所だけに出す（AI参考試算・未保存・未算定・計上保留・STAGE6反映済み）。
 * 「そろっている」と言えるのは、入力・確認が実際に済んだ効果だけ（入力のない欄は含めない） */
function ItemStatus({ item }: { item: FinanceItem }) {
  const overlap = item.reasons.filter(isOverlapReason);
  const missing = item.reasons.filter((r) => !isOverlapReason(r));
  const counted = item.state !== 'NOT_SET' && item.state !== 'STAGE6';
  const ready = counted && item.effect !== undefined && item.reasons.length === 0;
  return (
    <div className="plan-fin-status" data-state={item.state}>
      <span className="plan-fin-chip">{FINANCE_DISPLAY_STATE_LABEL[item.state]}</span>
      {overlap.length > 0 && <span className="plan-fin-note">重複の可能性があるため計上保留：{overlap.join('、')}</span>}
      {counted && missing.length > 0 && <span className="plan-fin-note">入力が必要：{missing.join('、')}</span>}
      {ready && (
        <span className="plan-fin-note" role={item.state === 'UNSAVED' ? 'note' : undefined}>
          計算に必要な項目はそろっています。「計画を保存」でSTAGE6に反映されます。
        </span>
      )}
    </div>
  );
}

function DraftCard({
  draft,
  item,
  answers,
  baseCtx,
  overlapOf,
  planPeriod,
  writable,
  onChange,
  addCost,
}: {
  draft: FinanceEffectDraft;
  item: FinanceItem;
  answers: FinanceAnswers;
  baseCtx: ReturnType<typeof financeConfirmContext>;
  overlapOf: FinanceOverlapOf;
  planPeriod: PlanPeriod | null;
  writable: boolean;
  onChange: (answers: FinanceAnswers) => void;
  addCost: AddCostView;
}) {
  const candidate = applyFinanceAnswers(draft, answers);
  const ctx: ReturnType<typeof financeConfirmContext> = { ...baseCtx, overlaps: overlapOf(candidate) };
  const isRevenue = draft.kind === 'REVENUE_UP';
  const isCost = draft.kind === 'COST_REDUCTION';
  const isService = candidate.method === 'QUANTITY_UNIT_PRICE';
  const costRateMode = isCost && (answers.costInputMode ?? (candidate.reductionBaseYen !== undefined ? 'RATE' : 'DIRECT')) === 'RATE';
  const costDirectMode = isCost && !costRateMode;
  const disabled = !writable;
  const set = (patch: Partial<FinanceAnswers>) => onChange({ ...answers, ...patch });
  const periodNote = periodOutsidePlanNote(candidate, planPeriod);
  const basisShort = basisShortOf(candidate.amountBasis);

  const improvementText = (): string => {
    if (!addCost.entered) return '年間利益改善額は、②の追加費用を入力すると計算します。';
    if (addCost.oneTime) return '追加費用は一回限りのため、年間利益改善額には含めません。';
    if (candidate.directAmountYen === undefined) return '年間削減額を入れると、年間利益改善額を計算します。';
    if (addCost.annualYen === undefined) return '追加費用の発生頻度と開始年月を入れると、年間利益改善額を計算します。';
    return `年間利益改善額＝年間削減額 ${amountText(candidate.directAmountYen)} − 追加費用（年額）${amountText(addCost.annualYen)} ＝ ${amountText(candidate.directAmountYen - addCost.annualYen)}`;
  };

  return (
    <div className="plan-param plan-fin-card" aria-label={`${draft.label}の財務効果`}>
      <div className="plan-fin-cardhead">
        <strong>{KIND_TITLE[draft.kind]}</strong>
      </div>
      <ItemStatus item={item} />
      {item.state === 'AI_REFERENCE' && <p className="plan-fin-formula">参考試算：{formulaOf(candidate)}</p>}
      {(isRevenue || isCost) && (
        <label className="plan-fin-field">
          計算方式
          <select
            aria-label={`${draft.label}の計算方式`}
            value={isRevenue ? (candidate.method ?? '') : costRateMode ? 'RATE' : 'DIRECT'}
            disabled={disabled}
            onChange={(e) =>
              set(isRevenue ? { method: e.target.value as FinanceEffect['method'] } : { costInputMode: e.target.value as 'RATE' | 'DIRECT' })
            }
          >
            {isRevenue ? (
              <>
                <option value="DIRECT_AMOUNT">金額を直接入力</option>
                <option value="FUNNEL">商談数×受注率×平均受注額</option>
                <option value="QUANTITY_UNIT_PRICE">サービス提供（顧客数×件数×単価）</option>
              </>
            ) : (
              <>
                <option value="RATE">削減対象の費用×想定削減率</option>
                <option value="DIRECT">年間削減額を直接入力</option>
              </>
            )}
          </select>
        </label>
      )}
      {costRateMode && (
        <>
          <ManYenField
            label="削減対象の年間費用（万円・年額）"
            ariaLabel={`${draft.label}の削減対象の年間費用`}
            disabled={disabled}
            valueYen={candidate.reductionBaseYen}
            onChangeYen={(yen) => set({ reductionBaseYen: yen })}
          />
          <label className="plan-fin-field">
            想定削減率（%）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              max={100}
              aria-label={`${draft.label}の想定削減率`}
              disabled={disabled}
              value={candidate.reductionRatePct ?? ''}
              onChange={(e) => set({ reductionRatePct: numberOrUndefined(e.target.value) })}
            />
          </label>
          <p className="plan-fin-note">
            年間削減額＝
            {candidate.reductionBaseYen === undefined || candidate.reductionRatePct === undefined
              ? '未入力（削減対象の年間費用と想定削減率を入れると計算します）'
              : `${formatYenScaled(candidate.reductionBaseYen)} × ${candidate.reductionRatePct}% ＝ ${amountText(candidate.directAmountYen)}`}
          </p>
        </>
      )}
      {costDirectMode && (
        <ManYenField
          label="年間削減額（万円・年額）"
          ariaLabel={`${draft.label}の年間削減額`}
          disabled={disabled}
          valueYen={candidate.directAmountYen}
          onChangeYen={(yen) => set({ directAmountYen: yen })}
        />
      )}
      {isRevenue && candidate.method === 'DIRECT_AMOUNT' && (
        <ManYenField
          label={`売上の金額（万円・${basisShort}）`}
          ariaLabel={`${draft.label}の売上の金額`}
          disabled={disabled}
          valueYen={candidate.directAmountYen}
          onChangeYen={(yen) => set({ directAmountYen: yen })}
        />
      )}
      {isRevenue && candidate.method === 'QUANTITY_UNIT_PRICE' && (
        <>
          <label className="plan-fin-field">
            顧客数（社）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              aria-label={`${draft.label}の顧客数`}
              disabled={disabled}
              value={candidate.serviceCustomers ?? ''}
              onChange={(e) => set({ serviceCustomers: numberOrUndefined(e.target.value) })}
            />
          </label>
          <label className="plan-fin-field">
            1社当たり月間件数
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              aria-label={`${draft.label}の1社当たり件数`}
              disabled={disabled}
              value={candidate.servicePerCustomerCount ?? ''}
              onChange={(e) => set({ servicePerCustomerCount: numberOrUndefined(e.target.value) })}
            />
          </label>
          <label className="plan-fin-field">
            1件当たり単価（円）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              aria-label={`${draft.label}の単価`}
              disabled={disabled}
              value={candidate.unitPriceYen ?? ''}
              onChange={(e) => set({ unitPriceYen: numberOrUndefined(e.target.value) })}
            />
          </label>
        </>
      )}
      {isRevenue && candidate.method === 'FUNNEL' && (
        <>
          <label className="plan-fin-field">
            商談数（社）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              aria-label={`${draft.label}の商談数`}
              disabled={disabled}
              value={candidate.meetingsPerPeriod ?? ''}
              onChange={(e) => set({ meetingsPerPeriod: numberOrUndefined(e.target.value) })}
            />
          </label>
          <label className="plan-fin-field">
            受注率（%）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              max={100}
              aria-label={`${draft.label}の受注率`}
              disabled={disabled}
              value={candidate.winRatePct ?? ''}
              onChange={(e) => set({ winRatePct: numberOrUndefined(e.target.value) })}
            />
          </label>
          <ManYenField
            label="平均受注額（万円・1件当たり）"
            ariaLabel={`${draft.label}の平均受注額`}
            disabled={disabled}
            valueYen={candidate.averageDealYen}
            onChangeYen={(yen) => set({ averageDealYen: yen })}
          />
        </>
      )}
      {isCost && <p className="plan-fin-note">発生頻度：年額（削減対象は年間費用のため、年額で固定します）</p>}
      {isService && <p className="plan-fin-note">発生頻度：月額（顧客数×1社当たり月間件数×1件当たり単価）</p>}
      {!isCost && (
        <label className="plan-fin-field">
          発生頻度
          <select
            aria-label={`${draft.label}の発生頻度`}
            value={candidate.amountBasis ?? ''}
            disabled={disabled}
            onChange={(e) => {
              const basis = (e.target.value || undefined) as SpendAmountBasis | undefined;
              set({ amountBasis: basis, ...(basis === 'TOTAL' ? { endYm: '' } : {}) });
            }}
          >
            <option value="">選んでください</option>
            {BASES.map((b) => (
              <option key={b} value={b}>
                {FINANCE_EFFECT_BASIS_LABEL[b]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="plan-fin-field">
        開始年月
        <input
          type="month"
          aria-label={`${draft.label}の開始年月`}
          value={answers.startYm ?? ''}
          disabled={disabled}
          onChange={(e) => set({ startYm: e.target.value })}
        />
      </label>
      <label className="plan-fin-field">
        {answers.amountBasis === 'TOTAL' ? '終了年月（一回限りは入力しません）' : '終了年月（空欄だと後の年度まで計上）'}
        <input
          type="month"
          aria-label={`${draft.label}の終了年月`}
          value={answers.endYm ?? ''}
          disabled={disabled || answers.amountBasis === 'TOTAL'}
          onChange={(e) => set({ endYm: e.target.value })}
        />
      </label>
      {isRevenue && (
        <>
          <label className="plan-fin-field">
            粗利率（%）
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min={0}
              max={100}
              aria-label={`${draft.label}の粗利率`}
              disabled={disabled}
              value={candidate.costRatePct === undefined ? '' : 100 - candidate.costRatePct}
              onChange={(e) => {
                const n = numberOrUndefined(e.target.value);
                set({ costRatePct: n === undefined || n > 100 ? undefined : 100 - n });
              }}
            />
          </label>
          <ManYenField
            label={`追加販売管理費等（万円・${basisShort}）`}
            ariaLabel={`${draft.label}の追加販売管理費等`}
            disabled={disabled}
            valueYen={candidate.sgaCostYen}
            onChangeYen={(yen) => set({ sgaCostYen: yen })}
          />
          {(ctx.hasCostEffect || addCost.entered) && candidate.sgaCostYen !== 0 && (
            <label className="plan-fin-field">
              追加販売管理費等と追加費用の関係
              <select
                aria-label={`${draft.label}の追加販売管理費等と追加費用`}
                value={candidate.sgaSameAsAddCost === undefined ? '' : candidate.sgaSameAsAddCost ? 'same' : 'different'}
                disabled={disabled}
                onChange={(e) => set({ sgaSameAsAddCost: e.target.value === '' ? undefined : e.target.value === 'same' })}
              >
                <option value="">未回答</option>
                <option value="same">②の追加費用にすべて含まれる</option>
                <option value="different">②の追加費用とは別に発生する</option>
              </select>
            </label>
          )}
          {!isService && (
            <label className="plan-fin-field">
              売上の区分
              <select
                aria-label={`${draft.label}の売上の区分`}
                value={answers.revenueKind ?? ''}
                disabled={disabled}
                onChange={(e) => set({ revenueKind: (e.target.value || undefined) as FinanceAnswers['revenueKind'] })}
              >
                <option value="">未回答</option>
                <option value="PAID_DEVELOPMENT">有償開発（開発費の受注）</option>
                <option value="MASS_PRODUCTION">量産（製品の販売）</option>
                <option value="SERVICE">サービス提供（役務）</option>
              </select>
            </label>
          )}
          {answers.operatingIncomeEffectYen !== undefined && ctx.hasCostEffect && (
            <label className="plan-fin-field">
              営業利益増分は、同じ案件の追加費用を差し引いた後の値ですか
              <select
                aria-label={`${draft.label}の営業利益増分と追加費用`}
                value={answers.opIncomeIncludesAddCost === undefined ? '' : answers.opIncomeIncludesAddCost ? 'yes' : 'no'}
                disabled={disabled}
                onChange={(e) => set({ opIncomeIncludesAddCost: e.target.value === '' ? undefined : e.target.value === 'yes' })}
              >
                <option value="">未回答</option>
                <option value="yes">含む（追加費用を差し引いた後）</option>
                <option value="no">含まない（追加費用は別に差し引く）</option>
              </select>
            </label>
          )}
        </>
      )}
      {isCost && (
        <>
          <p className="plan-fin-note">{improvementText()}</p>
          <details className="plan-fin-more">
            <summary>説明を見る</summary>
            <p>実際に削減できる費用を入力してください。費用配賦の見直しや作業時間の短縮だけでは計上しません。</p>
          </details>
        </>
      )}
      {ctx.overlaps.length > 0 && (
        <div className="plan-fin-note" aria-label={`${draft.label}の重複候補`}>
          <p>重なる可能性のある他の施策（{ctx.overlaps.length}件）：</p>
          <ul>
            {ctx.overlaps.map((o, i) => (
              <li key={`${o.deptName}|${o.projectTitle}|${i}`}>
                {o.deptName} / {o.projectTitle}：{o.reason}（{o.holding ? '計上を保留中' : '注意'}）
              </li>
            ))}
          </ul>
        </div>
      )}
      {(ctx.overlaps.some((o) => o.holding) || (isCost && ctx.revenueHasOperatingEffect === true)) && (
        <label className="plan-fin-field">
          {isCost && !ctx.overlaps.some((o) => o.holding)
            ? '同じ案件の売上増加で営業利益増分を計上しています。コスト削減との重複がないことの説明'
            : `同じ対象の可能性がある他の施策（${ctx.overlaps.filter((o) => o.holding).length}件）について、重複していない理由`}
          <textarea
            aria-label={`${draft.label}の重複の説明`}
            value={answers.overlapNote ?? ''}
            disabled={disabled}
            onChange={(e) => set({ overlapNote: e.target.value })}
          />
        </label>
      )}
      {periodNote && (
        <p role="note" className="plan-fin-note">
          {periodNote}
        </p>
      )}
    </div>
  );
}

/* ① 期待する財務効果：種類を選び、必要な入力欄だけ表示する。保存済みや入力中の効果は、種類を選び直しても隠さない */
export function Stage4FinanceConfirm({
  drafts,
  saved,
  planPeriod = null,
  writable,
  reasonNotWritable,
  answers,
  overlapOf = () => [],
  onAnswer,
  choice: choiceProp,
  onChoice,
}: {
  drafts: FinanceEffectDraft[];
  saved: FinanceEffect[];
  overlapOf?: FinanceOverlapOf;
  planPeriod?: PlanPeriod | null;
  writable: boolean;
  reasonNotWritable?: string;
  answers: FinanceAnswersByKind;
  onAnswer: (kind: FinanceEffectDraft['kind'], answers: FinanceAnswers) => void;
  /** 種類の選択。親が持つときに渡す（省略時は、この欄の中で持つ） */
  choice?: FinanceKindChoice | null;
  onChoice?: (choice: FinanceKindChoice) => void;
}) {
  const [innerChoice, setInnerChoice] = useState<FinanceKindChoice | null>(() => financeKindChoiceOf(drafts, saved));
  const choice = choiceProp !== undefined ? choiceProp : innerChoice;
  const setChoice = (next: FinanceKindChoice) => (onChoice ? onChoice(next) : setInnerChoice(next));
  const radioName = useId();
  const baseCtx = financeConfirmContext(drafts, saved, answers);
  const items = financeItemsOf({ drafts, saved, answers, overlapOf });
  const addCost = addCostViewOf(drafts, saved, answers);
  const visible = visibleEffectKindsOf({ choice, saved, answers });
  const shown = drafts.filter((d) => (d.kind === 'REVENUE_UP' || d.kind === 'COST_REDUCTION') && visible.includes(d.kind));

  return (
    <section aria-labelledby="stage4-finance-effects" className="plan-impact-estimate plan-fin-section">
      <h3 id="stage4-finance-effects" className="plan-h3">
        ① 期待する財務効果
      </h3>
      {planPeriod && (
        <p className="plan-fin-meta">
          計画期間：{planPeriod.startYm}〜{planPeriod.endYm}
        </p>
      )}
      {!writable && reasonNotWritable && <p className="plan-fin-note">{reasonNotWritable}</p>}
      <fieldset className="plan-fin-kinds" disabled={!writable}>
        <legend className="plan-fin-legend">効果の種類</legend>
        {KIND_CHOICES.map((o) => (
          <label key={o.value} className="plan-fin-choice">
            <input type="radio" name={radioName} value={o.value} checked={choice === o.value} onChange={() => setChoice(o.value)} />
            {o.label}
          </label>
        ))}
      </fieldset>
      {shown.length === 0 && (
        <p className="plan-fin-note">{choice === null ? '種類を選ぶと、入力欄が表示されます。' : '財務効果は算定しません。'}</p>
      )}
      {shown.map((draft) => {
        const savedOne = saved.find((e) => e.kind === draft.kind);
        const item = items.find((i) => i.kind === draft.kind);
        if (!item) return null;
        return (
          <DraftCard
            key={`${draft.kind}|${JSON.stringify(draft.base)}`}
            draft={draft}
            item={item}
            answers={answers[draft.kind] ?? initialFinanceAnswers(draft, savedOne)}
            baseCtx={baseCtx}
            overlapOf={overlapOf}
            planPeriod={planPeriod}
            writable={writable}
            onChange={(a) => onAnswer(draft.kind, a)}
            addCost={addCost}
          />
        );
      })}
    </section>
  );
}

/* ②の追加費用：未登録のときは入力欄を出さず、「＋追加費用を入力する」で開く。保存済みや入力中の値があれば最初から開く */
export function Stage4AddCostInput({
  drafts,
  saved,
  answers,
  overlapOf = () => [],
  planPeriod = null,
  writable,
  reasonNotWritable,
  onAnswer,
}: {
  drafts: FinanceEffectDraft[];
  saved: FinanceEffect[];
  answers: FinanceAnswersByKind;
  overlapOf?: FinanceOverlapOf;
  planPeriod?: PlanPeriod | null;
  writable: boolean;
  reasonNotWritable?: string;
  onAnswer: (kind: FinanceEffectDraft['kind'], answers: FinanceAnswers) => void;
}) {
  const [opened, setOpened] = useState(false);
  const draft = drafts.find((d) => d.kind === 'COST_INCREASE');
  if (!draft) return null;
  const savedOne = saved.find((e) => e.kind === 'COST_INCREASE');
  const current = answers.COST_INCREASE ?? initialFinanceAnswers(draft, savedOne);
  const isOpen = opened || !!savedOne || answers.COST_INCREASE !== undefined;
  if (!isOpen) {
    return (
      <div className="plan-fin-addrow">
        <button type="button" className="plan-fin-add" disabled={!writable} onClick={() => setOpened(true)}>
          ＋追加費用を入力する
        </button>
        {!writable && reasonNotWritable && <p className="plan-fin-note">{reasonNotWritable}</p>}
      </div>
    );
  }
  const item = financeItemsOf({ drafts, saved, answers, overlapOf }).find((i) => i.kind === 'COST_INCREASE');
  if (!item) return null;
  const candidate = applyFinanceAnswers(draft, current);
  const disabled = !writable;
  const set = (patch: Partial<FinanceAnswers>) => onAnswer('COST_INCREASE', { ...current, ...patch });
  const periodNote = periodOutsidePlanNote(candidate, planPeriod);

  return (
    <div className="plan-param plan-fin-card" aria-label={`${draft.label}の財務効果`}>
      <div className="plan-fin-cardhead">
        <strong>追加費用</strong>
      </div>
      <ItemStatus item={item} />
      {item.state === 'AI_REFERENCE' && <p className="plan-fin-formula">参考試算：{formulaOf(candidate)}</p>}
      {!writable && reasonNotWritable && <p className="plan-fin-note">{reasonNotWritable}</p>}
      <ManYenField
        label={`追加費用の金額（万円・${basisShortOf(candidate.amountBasis)}）`}
        ariaLabel={`${draft.label}の金額`}
        disabled={disabled}
        valueYen={candidate.directAmountYen}
        onChangeYen={(yen) => set({ directAmountYen: yen })}
      />
      <label className="plan-fin-field">
        発生頻度
        <select
          aria-label={`${draft.label}の発生頻度`}
          value={candidate.amountBasis ?? ''}
          disabled={disabled}
          onChange={(e) => {
            const basis = (e.target.value || undefined) as SpendAmountBasis | undefined;
            set({ amountBasis: basis, ...(basis === 'TOTAL' ? { endYm: '' } : {}) });
          }}
        >
          <option value="">選んでください</option>
          {BASES.map((b) => (
            <option key={b} value={b}>
              {FINANCE_EFFECT_BASIS_LABEL[b]}
            </option>
          ))}
        </select>
      </label>
      <label className="plan-fin-field">
        開始年月
        <input
          type="month"
          aria-label={`${draft.label}の開始年月`}
          value={current.startYm ?? ''}
          disabled={disabled}
          onChange={(e) => set({ startYm: e.target.value })}
        />
      </label>
      <label className="plan-fin-field">
        {current.amountBasis === 'TOTAL' ? '終了年月（一回限りは入力しません）' : '終了年月（空欄だと後の年度まで計上）'}
        <input
          type="month"
          aria-label={`${draft.label}の終了年月`}
          value={current.endYm ?? ''}
          disabled={disabled || current.amountBasis === 'TOTAL'}
          onChange={(e) => set({ endYm: e.target.value })}
        />
      </label>
      <details className="plan-fin-more">
        <summary>費用の計上方法</summary>
        <label className="plan-fin-choice">
          <input
            type="checkbox"
            checked={candidate.costIncludedInGrossProfit === true}
            disabled={disabled}
            onChange={(e) => set({ costIncludedInGrossProfit: e.target.checked ? true : undefined })}
          />
          粗利率の算定に使った売上原価に含まれる
        </label>
      </details>
      {periodNote && (
        <p role="note" className="plan-fin-note">
          {periodNote}
        </p>
      )}
    </div>
  );
}
