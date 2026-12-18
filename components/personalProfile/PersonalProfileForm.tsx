'use client';

import { FormEvent, useState } from 'react';
import {
  CONSULTING_STYLE_LABELS,
  CONSULTING_STYLES,
  JOB_TITLE_MAX_LENGTH,
  GRADE_LABEL_MAX_LENGTH,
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
  layout?: 'page' | 'modal';
};

const inputClass =
  'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-[14px] text-zinc-900 focus:outline-none focus:ring-2 focus:ring-accent/50';

/* app/globals.css の input 共通規則がラジオボタンにも当たるため、ラジオは専用の大きさと余白で上書きする */
const radioClass = 'm-0 h-4 w-4 shrink-0 cursor-pointer appearance-auto rounded-full border-zinc-400 p-0 accent-[#0071e3]';

const optionBase = 'flex cursor-pointer items-center gap-3 rounded-xl border text-zinc-800 transition';
const optionOn = 'border-accent bg-accent-soft text-accent-ink';
const optionOff = 'border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50';

export default function PersonalProfileForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  secondaryLabel,
  layout = 'page',
}: Props) {
  const [position, setPosition] = useState<PositionCategory | null>(initial?.positionCategory ?? null);
  const [jobTitle, setJobTitle] = useState(initial?.jobTitle ?? '');
  const [gradeLabel, setGradeLabel] = useState(initial?.gradeLabel ?? '');
  const [responsibilities, setResponsibilities] = useState(initial?.responsibilities ?? '');
  const [style, setStyle] = useState<ConsultingStyle>(initial?.consultingStyle ?? 'auto');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const modal = layout === 'modal';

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
        gradeLabel: gradeLabel.trim() || null,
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
    <form
      onSubmit={handleSubmit}
      className={modal ? 'flex min-h-0 flex-1 flex-col' : 'space-y-6'}
    >
      <div className={modal ? 'min-h-0 flex-1 space-y-4 overflow-y-auto pb-1 pr-1' : 'space-y-6'}>
        <fieldset>
          <legend className="mb-2 block text-[13px] font-semibold text-zinc-900">経営上の立場</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {POSITION_CATEGORIES.map((key) => {
              const on = position === key;
              return (
                <label key={key} className={`${optionBase} px-3 py-2.5 text-[14px] leading-5 ${on ? optionOn : optionOff}`}>
                  <input
                    type="radio"
                    name="positionCategory"
                    value={key}
                    checked={on}
                    onChange={() => setPosition(key)}
                    className={radioClass}
                  />
                  <span>{POSITION_LABELS[key]}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="pp-job-title" className="block text-[13px] font-semibold text-zinc-900">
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
            <label htmlFor="pp-grade-label" className="block text-[13px] font-semibold text-zinc-900">
              等級（任意・会社の人事評価基準との照合用）
            </label>
            <input
              id="pp-grade-label"
              className={inputClass}
              value={gradeLabel}
              maxLength={GRADE_LABEL_MAX_LENGTH}
              onChange={(e) => setGradeLabel(e.target.value)}
              placeholder="例：G3"
            />
          </div>
          <fieldset className="space-y-1">
            <legend className="block text-[13px] font-semibold text-zinc-900">希望するコンサルティングスタイル（任意）</legend>
            <div className="flex flex-wrap gap-2 pt-1">
              {CONSULTING_STYLES.map((key) => {
                const on = style === key;
                return (
                  <label
                    key={key}
                    className={`${optionBase} rounded-full px-3 py-1.5 text-[13px] leading-5 ${on ? optionOn : optionOff}`}
                  >
                    <input
                      type="radio"
                      name="consultingStyle"
                      value={key}
                      checked={on}
                      onChange={() => setStyle(key)}
                      className={radioClass}
                    />
                    <span>{CONSULTING_STYLE_LABELS[key]}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>

        <div className="space-y-1">
          <label htmlFor="pp-responsibilities" className="block text-[13px] font-semibold text-zinc-900">
            主な仕事・役割・責任（任意）
          </label>
          <textarea
            id="pp-responsibilities"
            className={`${inputClass} ${modal ? 'min-h-[64px]' : 'min-h-[96px]'}`}
            value={responsibilities}
            maxLength={RESPONSIBILITIES_MAX_LENGTH}
            onChange={(e) => setResponsibilities(e.target.value)}
            placeholder="例：新規顧客の開拓と、営業メンバーの育成"
          />
          <p className="text-right text-[12px] text-zinc-500">
            {responsibilities.length} / {RESPONSIBILITIES_MAX_LENGTH}
          </p>
        </div>

        {error && <p className="text-[13px] text-red-600">{error}</p>}
      </div>

      <div
        className={
          modal
            ? 'mt-4 flex shrink-0 flex-col-reverse gap-2 border-t border-zinc-200 pt-4 sm:flex-row sm:justify-end'
            : 'flex flex-wrap gap-2'
        }
      >
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className={`h-11 rounded-xl border border-zinc-300 bg-white px-5 text-[14px] font-medium text-zinc-900 disabled:opacity-50 ${modal ? 'w-full sm:w-auto' : ''}`}
          >
            {secondaryLabel ?? 'キャンセル'}
          </button>
        )}
        <button
          type="submit"
          disabled={saving}
          className={`h-11 rounded-xl bg-accent px-6 text-[14px] font-semibold text-white disabled:opacity-50 ${modal ? 'w-full sm:w-auto' : ''}`}
        >
          {saving ? '保存中…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
