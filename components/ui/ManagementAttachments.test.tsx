/** @jest-environment jsdom */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MANAGEMENT_FILE_MAX_BYTES } from '@/lib/autofill/attachmentLimits';
import ManagementAttachments from './ManagementAttachments';

function AttachmentField() {
  const [files, setFiles] = useState<File[]>([]);
  return <ManagementAttachments files={files} onChange={setFiles} />;
}

test('クリック選択とドロップで同じ容量・形式制限を適用し、追加と個別削除ができる', () => {
  render(<AttachmentField />);
  const input = screen.getByLabelText('資料を添付');
  const zone = screen.getByRole('button', { name: /ここにファイルをドラッグ/ });
  const click = jest.spyOn(input, 'click');
  fireEvent.click(zone);
  expect(click).toHaveBeenCalledTimes(1);
  const document = new File(['PDF'], 'report.PDF');
  const tooLarge = new File(['large'], 'large.xlsx');
  Object.defineProperty(tooLarge, 'size', { value: MANAGEMENT_FILE_MAX_BYTES + 1 });
  fireEvent.change(input, { target: { files: [document, tooLarge] } });
  expect(screen.getByRole('alert').textContent).toContain('20MB以内');
  expect(screen.queryByText('large.xlsx')).toBeNull();

  const excel = new File(['data'], 'actuals.xls');
  const unsupported = new File(['text'], 'notes.txt');
  const dataTransfer = { types: ['Files'], files: [document, excel, unsupported] };
  fireEvent.dragEnter(zone, { dataTransfer });
  expect(zone.classList.contains('bg-blue-100')).toBe(true);
  fireEvent.drop(zone, { dataTransfer });
  expect(zone.classList.contains('bg-blue-100')).toBe(false);
  expect(screen.getByRole('alert').textContent).toContain('対応形式はPDF・Excel・CSV');
  expect(screen.getAllByText('report.PDF')).toHaveLength(1);
  expect(screen.getByText('actuals.xls')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'report.PDFを削除' }));
  expect(screen.queryByText('report.PDF')).toBeNull();
  expect(screen.getByText('actuals.xls')).toBeTruthy();
});
