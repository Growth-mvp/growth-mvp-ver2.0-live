import { useId, useState } from 'react';
import { formatYenWithCommas, manInputToYen, yenToManInput } from '@/lib/stage4/planView/moneyInput';

/* 金額の入力欄（万円で入力し、円の値として扱う）。空欄は未入力のままで、0円にはしない */
export function ManYenField({
  label,
  ariaLabel,
  valueYen,
  onChangeYen,
  disabled,
}: {
  label: string;
  ariaLabel: string;
  valueYen: number | undefined;
  onChangeYen: (yen: number | undefined) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(() => yenToManInput(valueYen));
  const [seen, setSeen] = useState(valueYen);
  if (seen !== valueYen) {
    setSeen(valueYen);
    if (manInputToYen(text) !== valueYen) setText(yenToManInput(valueYen));
  }
  const invalid = text.trim() !== '' && manInputToYen(text) === undefined;
  return (
    <div className="plan-fin-field">
      <label htmlFor={id} className="plan-fin-label">
        {label}
      </label>
      <span className="plan-fin-input">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          aria-label={ariaLabel}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            onChangeYen(manInputToYen(e.target.value));
          }}
        />
        <span className="plan-fin-unit">万円</span>
      </span>
      <span className="plan-fin-preview">
        {invalid
          ? '数字で入力してください'
          : valueYen === undefined
            ? '未入力（0円とはみなしません）'
            : `＝ ${formatYenWithCommas(valueYen)}`}
      </span>
    </div>
  );
}
