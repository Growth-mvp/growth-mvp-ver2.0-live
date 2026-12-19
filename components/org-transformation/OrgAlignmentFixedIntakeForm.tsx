'use client';

import { useState } from 'react';
import { type CounterpartyType, type VisibilityMode } from '@/types/org-alignment';
import { AiProcessingBar } from '@/components/ui/AiProcessingStatus';

type FormSubmitData = {
  situationText: string;
  myRecognitionText: string;
  idealText: string;
  expectationText: string;
  counterpartyType: CounterpartyType;
  counterpartyDetail: string;
  visibilityMode: VisibilityMode;
};

type OrgAlignmentFixedIntakeFormProps = {
  onSubmit: (data: FormSubmitData) => Promise<void>;
};

/**
 * 対象（誰・どの部門・どの仕組み）の記述から counterpartyType を簡易判定する
 */
function inferCounterpartyType(text: string): CounterpartyType {
  const normalized = (text || '').toLowerCase();

  if (normalized.includes('経営') || normalized.includes('経営層') || normalized.includes('ceo') || normalized.includes('執行役')) {
    return 'executive';
  }
  if (normalized.includes('上司') || normalized.includes('管理職') || normalized.includes('マネージャー')) {
    return 'manager';
  }
  if (normalized.includes('顧客') || normalized.includes('お客様') || normalized.includes('クライアント')) {
    return 'customer';
  }
  if (normalized.includes('自部門') || normalized.includes('自部署') || normalized.includes('同じ部門')) {
    return 'own_department';
  }
  if (normalized.includes('他部門') || normalized.includes('他部署') || normalized.includes('別部門') || normalized.includes('関連部門')) {
    return 'other_department';
  }
  if (normalized.includes('管理部門') || normalized.includes('バックオフィス') || normalized.includes('hr') || normalized.includes('人事')) {
    return 'backoffice';
  }
  if (normalized.includes('現場') || normalized.includes('メンバー') || normalized.includes('チーム') || normalized.includes('スタッフ')) {
    return 'field_member';
  }

  return 'unknown';
}

const textareaClass =
  'min-h-[120px] w-full resize-none rounded-xl border border-slate-300 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-400 disabled:bg-slate-100';

export default function OrgAlignmentFixedIntakeForm({ onSubmit }: OrgAlignmentFixedIntakeFormProps) {
  const [whatHappened, setWhatHappened] = useState('');
  const [target, setTarget] = useState('');
  const [howFelt, setHowFelt] = useState('');
  const [expected, setExpected] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const canSubmit = whatHappened.trim().length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!canSubmit || isSubmitting) return;

    setIsSubmitting(true);

    try {
      const data: FormSubmitData = {
        situationText: whatHappened.trim(),
        counterpartyDetail: target.trim(),
        counterpartyType: inferCounterpartyType(target),
        myRecognitionText: howFelt.trim(),
        idealText: expected.trim(),
        expectationText: expected.trim(),
        // 氏名の扱いは、送信内容を確認する段階で選ぶ（既定は伏せる）
        visibilityMode: 'anonymous',
      };

      await onSubmit(data);
    } catch (error) {
      console.error('Form submission error:', error);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="space-y-3 border-b border-slate-100 pb-6">
        <h3 className="text-lg font-bold text-slate-950">STEP1：違和感を伝える</h3>
        <p className="text-sm leading-6 text-slate-600">
          人や部署を責めるためではなく、「認識のズレ」として整理するために入力してください。
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="whatHappened" className="block text-sm font-semibold text-slate-950">
          何が起きましたか？<span className="ml-1 text-red-600">（必須）</span>
        </label>
        <p className="text-xs text-slate-500">事実を、場面が分かるように書いてください。うまく整理できていなくても大丈夫です。</p>
        <textarea
          id="whatHappened"
          value={whatHappened}
          onChange={(e) => setWhatHappened(e.target.value)}
          placeholder="例）先月の面談で、上司は『まずは売上数字を達成することが優先』と言った。"
          disabled={isSubmitting}
          className={textareaClass}
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="target" className="block text-sm font-semibold text-slate-950">
          誰・どの部門・どの仕組みに関わることですか？<span className="ml-1 text-xs font-normal text-slate-500">（任意）</span>
        </label>
        <textarea
          id="target"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder="例）営業部門の上司の行動。営業成績を重視する人事評価制度。"
          disabled={isSubmitting}
          className={textareaClass}
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="howFelt" className="block text-sm font-semibold text-slate-950">
          どう受け止めましたか？<span className="ml-1 text-xs font-normal text-slate-500">（任意）</span>
        </label>
        <textarea
          id="howFelt"
          value={howFelt}
          onChange={(e) => setHowFelt(e.target.value)}
          disabled={isSubmitting}
          className={textareaClass}
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="expected" className="block text-sm font-semibold text-slate-950">
          本来どうあるべきだと思いますか？何を期待していましたか？<span className="ml-1 text-xs font-normal text-slate-500">（任意）</span>
        </label>
        <textarea
          id="expected"
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
          disabled={isSubmitting}
          className={textareaClass}
        />
      </div>

      <div className="rounded-xl bg-slate-50 p-4 text-xs leading-6 text-slate-600">
        <p className="font-semibold text-slate-700">AIでの整理について</p>
        <p className="mt-1">
          「この内容で認識のズレを整理する」を押すと、入力内容はAIに送られ、認識のズレの整理に使われます。
          整理が完了すると、入力とAIの整理結果は本人専用履歴に保存され、本人が後から確認・削除できます。管理者には届きません。
          管理者への相談やAI回答での二次利用は、内容を確認したうえで別途同意・操作した場合だけ行われます。
        </p>
      </div>

      <AiProcessingBar prefix="org.intake" />

      <button
        type="submit"
        disabled={!canSubmit || isSubmitting}
        className={`w-full rounded-xl px-6 py-3 font-semibold transition-colors ${
          !canSubmit || isSubmitting
            ? 'cursor-not-allowed bg-slate-200 text-slate-400'
            : 'bg-accent-action text-white hover:bg-accent-hover'
        }`}
      >
        {isSubmitting ? '送信しています…' : 'この内容で認識のズレを整理する'}
      </button>
    </form>
  );
}
