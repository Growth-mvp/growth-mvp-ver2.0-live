'use client';

import { useRef, useState, type DragEvent } from 'react';
import { MANAGEMENT_FILE_ACCEPT, MANAGEMENT_FILE_MAX_BYTES } from '@/lib/autofill/attachmentLimits';

const fileKey = (file: File) => JSON.stringify([file.name, file.size, file.lastModified]);
const extensions = MANAGEMENT_FILE_ACCEPT.split(',');

export default function ManagementAttachments({
  files, onChange, disabled, className,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  function add(incoming: FileList) {
    if (disabled) return;
    const next = new Map(files.map((file) => [fileKey(file), file]));
    const messages: string[] = [];
    for (const file of Array.from(incoming)) {
      if (!extensions.some((ext) => file.name.toLowerCase().endsWith(ext))) {
        messages.push(`${file.name}：対応形式はPDF・Excel・CSVです。`);
      } else if (file.size > MANAGEMENT_FILE_MAX_BYTES) {
        messages.push(`${file.name}：1ファイル20MB以内の資料を選択してください。`);
      } else if (!next.has(fileKey(file))) {
        next.set(fileKey(file), file);
      }
    }
    setErrors(messages);
    if (next.size !== files.length) onChange([...next.values()]);
  }

  function isFileDrag(event: DragEvent) {
    return event.dataTransfer.types.includes('Files');
  }

  return (
    <div className={className}>
      <input
        ref={input}
        type="file"
        aria-label="資料を添付"
        accept={MANAGEMENT_FILE_ACCEPT}
        multiple
        disabled={disabled}
        hidden
        onChange={(event) => {
          if (event.currentTarget.files) add(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />
      <div
        onDragEnter={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          if (!disabled) {
            dragDepth.current += 1;
            setDragging(true);
          }
        }}
        onDragOver={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          add(event.dataTransfer.files);
        }}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={() => input.current?.click()}
          className={`block w-full rounded-md border border-dashed px-3 py-2 text-xs text-slate-700 transition-colors focus-visible:outline-blue-600 disabled:opacity-50 ${
            dragging && !disabled ? 'border-blue-600 bg-blue-100' : 'border-blue-300 bg-blue-50 hover:bg-blue-100'
          }`}
        >
          <strong className="block text-blue-900">ここにファイルをドラッグ＆ドロップ</strong>
          <span className="block">またはクリックしてファイルを選択</span>
          <span className="block text-slate-600">PDF・Excel・CSV（複数ファイル可）</span>
        </button>
      </div>
      {files.length > 0 && (
        <ul className="mt-1 space-y-1 text-xs">
          {files.map((file) => (
            <li key={fileKey(file)} className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1">
              <span className="min-w-0 break-all">{file.name}</span>
              <button
                type="button"
                className="shrink-0 text-blue-800 underline disabled:opacity-50"
                aria-label={`${file.name}を削除`}
                disabled={disabled}
                onClick={() => onChange(files.filter((item) => item !== file))}
              >
                削除
              </button>
            </li>
          ))}
        </ul>
      )}
      {errors.length > 0 && <p role="alert" className="mt-1 text-xs text-red-700">{errors.join(' ')}</p>}
    </div>
  );
}
