'use client';

import { useState } from 'react';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ALIGNMENT_DRAFT_SECTIONS } from '@/lib/orgAlignment/alignmentDraft';
import { downloadAlignmentDraftWord } from '@/lib/orgAlignment/alignmentDraftWord';
import { URGENCY_LEVEL_LABEL } from '@/lib/orgAlignment/urgency';
import type { AlignmentDraftSections, OrgAlignmentUrgency } from '@/types/org-alignment';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sections: AlignmentDraftSections;
  isPersisted: boolean;
  urgency?: OrgAlignmentUrgency | null;
  onSave: (sections: AlignmentDraftSections) => Promise<void> | void;
};

export default function AlignmentDraftDialog({ open, onOpenChange, sections, isPersisted, urgency, onSave }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden p-0">
        <AlignmentDraftEditor
          sections={sections}
          isPersisted={isPersisted}
          urgency={urgency ?? null}
          onSave={onSave}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function AlignmentDraftEditor({
  sections,
  isPersisted,
  urgency,
  onSave,
  onClose,
}: {
  sections: AlignmentDraftSections;
  isPersisted: boolean;
  urgency: OrgAlignmentUrgency | null;
  onSave: (sections: AlignmentDraftSections) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AlignmentDraftSections>(sections);
  const [downloading, setDownloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const isDirty = JSON.stringify(draft) !== JSON.stringify(sections);

  function updateSection(key: keyof AlignmentDraftSections, value: string) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  function handleClose() {
    if (isDirty && !window.confirm('保存していない変更を破棄して閉じますか？')) return;
    onClose();
  }

  async function handleDownload() {
    setDownloading(true);
    setErrorMessage('');
    try {
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      await downloadAlignmentDraftWord(draft, `すり合わせ文_${date}.docx`, urgency);
    } catch {
      setErrorMessage('Word文書の作成に失敗しました。もう一度お試しください。');
    } finally {
      setDownloading(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    setErrorMessage('');
    try {
      await onSave(draft);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '保存に失敗しました。もう一度お試しください。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="border-b border-slate-200 bg-white px-6 py-4 pr-12">
        <DialogTitle className="text-base font-bold text-slate-900">すり合わせ文の作成・編集</DialogTitle>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          自分用に編集でき、自動送信・共有されません。保存すると「すり合わせ履歴」から再開できます。報告が必要な場合は、該当する社内窓口を利用してください。
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-slate-100 p-6">
        <article className="mx-auto max-w-2xl bg-white px-10 py-10 font-serif text-slate-900 shadow-sm">
          <h2 className="mb-6 text-center text-2xl font-bold">すり合わせ文</h2>
          {urgency && (
            <div className="mb-8 rounded-md border border-slate-300 px-4 py-3 font-sans text-sm leading-7">
              <p className="font-bold">
                緊急性の目安：{URGENCY_LEVEL_LABEL[urgency.level]}
              </p>
              <p className="mt-1 text-slate-700">判定根拠：{urgency.basis}</p>
              <p className="mt-1 text-slate-700">{urgency.guidance}</p>
              <p className="mt-1 text-xs text-slate-500">※入力内容から見た目安であり、確定判定ではありません。</p>
            </div>
          )}
          {ALIGNMENT_DRAFT_SECTIONS.map(({ key, heading }) => (
            <section key={key} className="mb-8">
              <h3 className="mb-2 border-b border-slate-300 pb-1 text-base font-bold">{heading}</h3>
              <label htmlFor={`alignment-draft-${key}`} className="sr-only">
                {heading}
              </label>
              <textarea
                id={`alignment-draft-${key}`}
                value={draft[key]}
                onChange={(event) => updateSection(key, event.target.value)}
                rows={5}
                className="w-full resize-y rounded-md border border-transparent bg-transparent px-1 py-1 text-[15px] leading-8 text-slate-900 hover:border-slate-200 focus:border-blue-300 focus:bg-blue-50/40 focus:outline-none"
              />
            </section>
          ))}
        </article>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 bg-white px-6 py-4">
        {errorMessage && (
          <p role="alert" className="mr-auto text-sm text-red-600">
            {errorMessage}
          </p>
        )}
        <button
          type="button"
          onClick={handleClose}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          閉じる
        </button>
        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          className="rounded-xl border border-blue-300 bg-white px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {downloading ? '作成中…' : 'Word形式でダウンロード'}
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={(!isDirty && isPersisted) || saving}
          className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {saving ? '保存中…' : isPersisted && !isDirty ? '保存済み' : '編集を保存'}
        </button>
      </div>
    </>
  );
}
