'use client';

import { FormEvent, useState } from 'react';
import {
  CONSULTING_STYLE_LABELS,
  CONSULTING_STYLES,
  JOB_TITLE_MAX_LENGTH,
  POSITION_CATEGORIES,
  POSITION_LABELS,
  RESPONSIBILITIES_MAX_LENGTH,
  type ConsultingStyle,
  type PersonalProfile,
  type PersonalProfileInput,
  type PositionCategory,
} from '@/lib/personalProfile/profile';

type Props = {
  initial: PersonalProfile | null;
  submitLabel: string;
  onSubmit: (input: PersonalProfileInput) => Promise<void>;
  onCancel?: () => void;
  secondaryLabel?: string;
};

const inputClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-[14px] text-zinc-900 focus:outline-none focus:ring-2 focus:ring-accent/50';

export default function PersonalProfileForm({ initial, submitLabel, onSubmit, onCancel, secondaryLabel }: Props) {
  const [position, setPosition] = useState<PositionCategory | null>(initial?.positionCategory ?? null);
  const [jobTitle, setJobTitle] = useState(initial?.jobTitle ?? '');
  const [responsibilities, setResponsibilities] = useState(initial?.responsibilities ?? '');
  const [style, setStyle] = useState<ConsultingStyle>(initial?.consultingStyle ?? 'auto');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!position) {
      setError('経営上の立場を選んでください。');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await onSubmit({
        positionCategory: position,
        jobTitle: jobTitle.trim() || null,
        responsibilities: responsibilities.trim() || null,
        consultingStyle: style,
      });
    } catch {
      setError('保存できませんでした。時間をおいて再度お試しください。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <fieldset className="space-y-2 text-left">
        <legend className="mb-2 block text-left text-[14px] font-semibold text-zinc-900">経営上の立場</legend>
        {POSITION_CATEGORIES.map((key) => (
          <label key={key} className="flex items-center gap-2 text-left text-[14px] text-zinc-800">
            <input
              type="radio"
              name="positionCategory"
              value={key}
              checked={position === key}
              onChange={() => setPosition(key)}
            />
            {POSITION_LABELS[key]}
          </label>
        ))}
      </fieldset>

      <div className="space-y-1">
        <label htmlFor="pp-job-title" className="text-[14px] font-semibold text-zinc-900">
          役職（任意）
        </label>
        <input
          id="pp-job-title"
          className={inputClass}
          value={jobTitle}
          maxLength={JOB_TITLE_MAX_LENGTH}
          onChange={(e) => setJobTitle(e.target.value)}
          placeholder="例：営業部長"
        />
      </div>

      <div className="space-y-1">
        <label htmlFor="pp-responsibilities" className="text-[14px] font-semibold text-zinc-900">
          主な仕事・役割・責任（任意）
        </label>
        <textarea
          id="pp-responsibilities"
          className={`${inputClass} min-h-[96px]`}
          value={responsibilities}
          maxLength={RESPONSIBILITIES_MAX_LENGTH}
          onChange={(e) => setResponsibilities(e.target.value)}
          placeholder="例：新規顧客の開拓と、営業メンバーの育成"
        />
        <p className="text-right text-[12px] text-zinc-500">
          {responsibilities.length} / {RESPONSIBILITIES_MAX_LENGTH}
        </p>
      </div>

      <fieldset className="space-y-2 text-left">
        <legend className="mb-2 block text-left text-[14px] font-semibold text-zinc-900">希望するコンサルティングスタイル（任意）</legend>
        {CONSULTING_STYLES.map((key) => (
          <label key={key} className="flex items-center gap-2 text-left text-[14px] text-zinc-800">
            <input
              type="radio"
              name="consultingStyle"
              value={key}
              checked={style === key}
              onChange={() => setStyle(key)}
            />
            {CONSULTING_STYLE_LABELS[key]}
          </label>
        ))}
      </fieldset>

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving}
          className="h-10 rounded-xl bg-accent px-5 text-[14px] font-semibold text-white disabled:opacity-50"
        >
          {saving ? '保存中…' : submitLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="h-10 rounded-xl border border-zinc-300 bg-white px-5 text-[14px] font-medium text-zinc-900 disabled:opacity-50"
          >
            {secondaryLabel ?? 'キャンセル'}
          </button>
        )}
      </div>
    </form>
  );
}
