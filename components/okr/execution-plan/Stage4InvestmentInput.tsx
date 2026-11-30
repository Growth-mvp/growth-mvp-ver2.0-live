import type { ReactNode } from 'react';
import {
  checkInvestmentRow,
  investmentRowFromAddCost,
  investmentRowOf,
  newInvestmentRow,
  type InvestmentRowDraft,
  type OpexRelation,
} from '@/lib/stage4/planView/investmentRows';
import { formatManYen } from '@/lib/stage4/planView/moneyInput';
import type { ExecutionHumanInvestment, FinanceEffect, SpendAmountBasis } from '@/types/strategy';
import { ManYenField } from './ManYenField';

type Category = 'CAPEX' | 'OPEX';

const BASIS_OPTIONS: { value: SpendAmountBasis; label: string }[] = [
  { value: 'TOTAL', label: '総額（期間全体の金額）' },
  { value: 'MONTHLY', label: '月額' },
  { value: 'ANNUAL', label: '年額' },
];

const BASIS_SHORT_LABEL: Record<SpendAmountBasis, string> = { TOTAL: '総額', MONTHLY: '月額', ANNUAL: '年額' };

const GROUP_TITLE: Record<Category, string> = {
  CAPEX: '設備投資（CAPEX）',
  OPEX: '追加経費（OPEX）',
};

const ADD_LABEL: Record<Category, string> = {
  CAPEX: '＋設備投資を追加',
  OPEX: '＋追加経費を追加',
};

const RELATION_LABEL: Record<OpexRelation, string> = {
  IN_PLAN: '営業利益に含めている（既存の計画に計上済み）',
  NOT_IN_PLAN: '営業利益に含めていない（STAGE6で営業利益から差し引く）',
  SAME_AS_ADD_COST: '追加費用と同じ費用（二重に差し引かない）',
  DIFFERENT_FROM_ADD_COST: '追加費用とは別の費用（営業利益から差し引く）',
};

const categoryOfRecord = (record: ExecutionHumanInvestment): Category => (record.spend?.category === 'OPEX' ? 'OPEX' : 'CAPEX');

function savedTimingText(record: ExecutionHumanInvestment): string {
  const spend = record.spend;
  if (!spend) return '';
  if (spend.recurrence === 'ONE_TIME') return `${spend.paymentYm ?? '未設定'}に一時支出`;
  const basis = spend.amountBasis ? BASIS_SHORT_LABEL[spend.amountBasis] : '金額基準未設定';
  return `${spend.startYm ?? '未設定'}〜${spend.endYm ?? '未設定'}・${basis}`;
}

function SavedRow({
  record,
  pendingRemoval,
  onEdit,
  onRemove,
  onCancelRemove,
  disabled,
  editDisabled,
}: {
  record: ExecutionHumanInvestment;
  pendingRemoval: boolean;
  onEdit: () => void;
  onRemove?: () => void;
  onCancelRemove: () => void;
  disabled: boolean;
  /** 同じ明細を入力中のときは編集を止める（削除は入力中の内容を捨てて行える） */
  editDisabled: boolean;
}) {
  const category = categoryOfRecord(record);
  const relation = category === 'OPEX' && record.spend?.opexRelation ? RELATION_LABEL[record.spend.opexRelation] : null;
  return (
    <li className="plan-fin-saved">
      <span className="plan-fin-saved-name">{record.name}</span>
      <span className="plan-fin-saved-amount">{record.amount === undefined ? '未入力' : formatManYen(record.amount)}</span>
      <span className="plan-fin-saved-timing">{savedTimingText(record)}</span>
      {relation && <span className="plan-note">{relation}</span>}
      <span className="plan-fin-saved-actions">
        {pendingRemoval ? (
          <>
            <span role="status">削除予定（「計画を保存」で削除します。登録済みの月次実績は残り、STAGE6では計画なしとして確認できます）</span>{' '}
            <button type="button" onClick={onCancelRemove} disabled={disabled}>
              取り消し
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onEdit} disabled={disabled || editDisabled}>
              編集
            </button>
            {onRemove && (
              <>
                {' '}
                <button type="button" onClick={onRemove} disabled={disabled}>
                  削除
                </button>
              </>
            )}
          </>
        )}
      </span>
    </li>
  );
}

function DraftRow({
  row,
  disabled,
  addCostConfirmed,
  onChange,
  onRemove,
}: {
  row: InvestmentRowDraft;
  disabled: boolean;
  addCostConfirmed: boolean;
  onChange: (next: InvestmentRowDraft) => void;
  onRemove: () => void;
}) {
  const set = (patch: Partial<InvestmentRowDraft>) => onChange({ ...row, ...patch });
  const check = checkInvestmentRow(row);
  const isOpex = row.category === 'OPEX';
  const label = row.name.trim() || (isOpex ? '追加経費' : '設備投資');
  const basisText =
    row.recurrence === 'ONE_TIME'
      ? '一時支出・総額'
      : row.recurrence === 'RECURRING'
        ? row.amountBasis
          ? BASIS_SHORT_LABEL[row.amountBasis]
          : '金額基準は下で選択'
        : '支出形態は下で選択';
  const relationAnswer = row.opexRelation === 'IN_PLAN' ? 'IN' : row.opexRelation ? 'OUT' : '';
  const addCostAnswer = row.opexRelation === 'SAME_AS_ADD_COST' ? 'same' : row.opexRelation === 'DIFFERENT_FROM_ADD_COST' ? 'different' : '';

  return (
    <div className="plan-param plan-fin-card" aria-label={`${label}の入力`}>
      <label className="plan-fin-field">
        {isOpex ? '費用の内容' : '投資内容'}
        <input
          type="text"
          aria-label={isOpex ? '追加経費の項目名' : '設備投資の項目名'}
          value={row.name}
          disabled={disabled}
          onChange={(e) => set({ name: e.target.value })}
        />
      </label>
      <ManYenField
        label={`金額（万円・${basisText}）`}
        ariaLabel={isOpex ? '追加経費の金額' : '設備投資の金額'}
        disabled={disabled}
        valueYen={row.amount.trim() === '' ? undefined : Number(row.amount)}
        onChangeYen={(yen) => set({ amount: yen === undefined ? '' : String(yen) })}
      />
      <label className="plan-fin-field">
        支出形態
        <select
          aria-label="投資・追加費用の支出形態"
          value={row.recurrence}
          disabled={disabled}
          onChange={(e) => set({ recurrence: e.target.value as InvestmentRowDraft['recurrence'] })}
        >
          <option value="">選んでください</option>
          <option value="ONE_TIME">一時支出</option>
          <option value="RECURRING">継続支出</option>
        </select>
      </label>
      {row.recurrence === 'ONE_TIME' && (
        <label className="plan-fin-field">
          支出年月（必須）
          <input type="month" aria-label="投資・追加費用の支出年月" value={row.paymentYm} disabled={disabled} onChange={(e) => set({ paymentYm: e.target.value })} />
        </label>
      )}
      {row.recurrence === 'RECURRING' && (
        <>
          <label className="plan-fin-field">
            金額基準（総額・月額・年額）
            <select
              aria-label="投資・追加費用の金額基準"
              value={row.amountBasis}
              disabled={disabled}
              onChange={(e) => set({ amountBasis: e.target.value as InvestmentRowDraft['amountBasis'] })}
            >
              <option value="">選んでください</option>
              {BASIS_OPTIONS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
          <label className="plan-fin-field">
            開始年月
            <input type="month" aria-label="投資・追加費用の開始年月" value={row.startYm} disabled={disabled} onChange={(e) => set({ startYm: e.target.value })} />
          </label>
          <label className="plan-fin-field">
            終了年月
            <input type="month" aria-label="投資・追加費用の終了年月" value={row.endYm} disabled={disabled} onChange={(e) => set({ endYm: e.target.value })} />
          </label>
        </>
      )}
      {isOpex && (
        <>
          <fieldset className="plan-fin-kinds" disabled={disabled}>
            <legend>この費用は、先ほどの利益計算に含めていますか？</legend>
            <label className="plan-fin-choice">
              <input
                type="radio"
                name={`${row.key}-relation`}
                checked={relationAnswer === 'IN'}
                onChange={() => set({ opexRelation: 'IN_PLAN' })}
              />
              既に含めている
            </label>
            <label className="plan-fin-choice">
              <input
                type="radio"
                name={`${row.key}-relation`}
                checked={relationAnswer === 'OUT'}
                onChange={() =>
                  set({ opexRelation: row.opexRelation === 'SAME_AS_ADD_COST' || row.opexRelation === 'DIFFERENT_FROM_ADD_COST' ? row.opexRelation : 'NOT_IN_PLAN' })
                }
              />
              含めていない（STAGE6で営業利益から差し引く）
            </label>
          </fieldset>
          {addCostConfirmed && relationAnswer === 'OUT' && (
            <label className="plan-fin-field">
              この案件の確認済みの追加費用と同じ費用ですか
              <select
                aria-label="投資・追加費用の追加費用との関係"
                value={addCostAnswer}
                disabled={disabled}
                onChange={(e) =>
                  set({
                    opexRelation:
                      e.target.value === 'same' ? 'SAME_AS_ADD_COST' : e.target.value === 'different' ? 'DIFFERENT_FROM_ADD_COST' : 'NOT_IN_PLAN',
                  })
                }
              >
                <option value="">未回答（二重に差し引かず、保留します）</option>
                <option value="same">同じ費用（追加費用に含めて差し引く。二重に差し引かない）</option>
                <option value="different">別の費用（営業利益から別に差し引く）</option>
              </select>
            </label>
          )}
          <p className="plan-note">「既に含めている」を選ぶと、営業利益からは差し引きません。</p>
        </>
      )}
      {!check.ok && <p className="plan-note">未入力のため保存されません：{check.reasons.join('、')}</p>}
      {check.ok && <p className="plan-note">入力がそろいました。「計画を保存」で保存されます。</p>}
      <button type="button" onClick={onRemove} disabled={disabled}>
        この行を削除
      </button>
    </div>
  );
}

/* ② 必要投資額・追加経費：設備投資と追加経費に分けて入力する。財務効果の追加費用と同じ費用は、ボタンで同じ内容を入れられる */
export function Stage4InvestmentInput({
  saved,
  rows,
  writable,
  reasonNotWritable,
  addCostConfirmed = false,
  addCostSaved,
  addCostSlot,
  pendingRemovals = [],
  onChangeRemovals,
  onChange,
  newRecordId,
}: {
  saved: ExecutionHumanInvestment[];
  rows: InvestmentRowDraft[];
  writable: boolean;
  reasonNotWritable?: string;
  /** 同じ案件に確認済みの追加費用（COST_INCREASE）があるか。OPEXとの同一費用の確認に使う */
  addCostConfirmed?: boolean;
  /** 保存済みの財務効果の追加費用。同じ費用を追加経費の行に入れるときに使う */
  addCostSaved?: FinanceEffect;
  /** 財務効果上の追加費用の入力欄（②の先頭に表示する） */
  addCostSlot?: ReactNode;
  /** 削除予定の投資明細のID。「計画を保存」で削除する */
  pendingRemovals?: string[];
  onChangeRemovals?: (ids: string[]) => void;
  onChange: (rows: InvestmentRowDraft[]) => void;
  newRecordId: () => string;
}) {
  const disabled = !writable;
  const editingIds = new Set(rows.map((r) => r.recordId));
  const pendingIds = new Set(pendingRemovals);
  const canPrefill = addCostConfirmed && addCostSaved?.directAmountYen !== undefined;

  return (
    <section aria-labelledby="stage4-investment-input" className="plan-impact-estimate plan-fin-section">
      <h3 id="stage4-investment-input" className="plan-h3">
        ② 必要投資額・追加経費
      </h3>
      {!writable && reasonNotWritable && <p className="plan-fin-note">{reasonNotWritable}</p>}
      <details className="plan-fin-more">
        <summary>追加費用と追加経費の違い</summary>
        <div>
          <p>追加費用：①の財務効果の年間利益から差し引く費用です。売上増加やコスト削減と一緒に入力します。</p>
          <p>追加経費：人件費・外注費など、この施策で増える費用です。「含めていない」を選んだものだけ、営業利益から差し引きます。</p>
          <p>同じ費用を両方に入れるときは、二度入力せず、「財務効果の追加費用と同じ費用を入れる」か「同じ費用」を選んでください。</p>
          <p>設備投資（CAPEX）：設備など長く使う投資です。支出年度の投資CFに一度だけ反映します。</p>
        </div>
      </details>
      {addCostSlot}
      {(['CAPEX', 'OPEX'] as const).map((category) => {
        const savedRows = saved.filter((r) => categoryOfRecord(r) === category);
        const draftRows = rows.filter((r) => r.category === category);
        return (
          <div key={category} className="plan-fin-group" aria-label={GROUP_TITLE[category]}>
            <h4 className="plan-fin-sub">{GROUP_TITLE[category]}</h4>
            {savedRows.length > 0 && (
              <ul className="plan-fin-list" aria-label={`保存済みの${GROUP_TITLE[category]}`}>
                {savedRows.map((record) => {
                  const id = String(record.id);
                  const pending = pendingIds.has(id);
                  return (
                    <SavedRow
                      key={id}
                      record={record}
                      pendingRemoval={pending}
                      disabled={disabled}
                      editDisabled={editingIds.has(id) && !pending}
                      onEdit={() => onChange([...rows, investmentRowOf(record)])}
                      onRemove={
                        onChangeRemovals
                          ? () => {
                              onChangeRemovals([...pendingRemovals, id]);
                              onChange(rows.filter((r) => r.recordId !== id));
                            }
                          : undefined
                      }
                      onCancelRemove={() => onChangeRemovals?.(pendingRemovals.filter((x) => x !== id))}
                    />
                  );
                })}
              </ul>
            )}
            {draftRows.map((row) => (
              <DraftRow
                key={row.key}
                row={row}
                disabled={disabled}
                addCostConfirmed={addCostConfirmed}
                onChange={(next) => onChange(rows.map((r) => (r.key === row.key ? next : r)))}
                onRemove={() => onChange(rows.filter((r) => r.key !== row.key))}
              />
            ))}
            {category === 'OPEX' && canPrefill && (
              <button
                type="button"
                className="plan-fin-link"
                disabled={disabled}
                onClick={() => addCostSaved && onChange([...rows, investmentRowFromAddCost(addCostSaved, newRecordId())])}
              >
                財務効果の追加費用と同じ費用を入れる
              </button>
            )}
            <button
              type="button"
              className="plan-fin-add"
              disabled={disabled}
              onClick={() => onChange([...rows, newInvestmentRow(newRecordId(), category)])}
            >
              {ADD_LABEL[category]}
            </button>
          </div>
        );
      })}
    </section>
  );
}
