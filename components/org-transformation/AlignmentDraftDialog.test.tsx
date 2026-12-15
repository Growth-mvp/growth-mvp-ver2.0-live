/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/lib/orgAlignment/alignmentDraftWord', () => ({
  downloadAlignmentDraftWord: jest.fn(async () => undefined),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AlignmentDraftDialog = require('./AlignmentDraftDialog').default as typeof import('./AlignmentDraftDialog').default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { downloadAlignmentDraftWord: mockDownload } = require('@/lib/orgAlignment/alignmentDraftWord') as {
  downloadAlignmentDraftWord: jest.Mock;
};

const SECTIONS = {
  facts: '会議で優先順位が変わった',
  criteria: '現場の負荷を重視',
  evidence: '判断の数字を教えてほしい',
  agreement: '理由の共有方法を決めたい',
};

function renderDialog(overrides: Partial<React.ComponentProps<typeof AlignmentDraftDialog>> = {}) {
  const onSave = jest.fn();
  const onOpenChange = jest.fn();
  render(
    <AlignmentDraftDialog
      open
      onOpenChange={onOpenChange}
      sections={SECTIONS}
      isPersisted
      onSave={onSave}
      {...overrides}
    />,
  );
  return { onSave, onOpenChange };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('すり合わせ文モーダル', () => {
  it('4見出しの編集欄を表示し、初期値を入れる', () => {
    renderDialog();
    for (const heading of ['事実', '双方の判断基準', '確認したい根拠', '合意したいこと']) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    }
    expect((screen.getByLabelText('事実') as HTMLTextAreaElement).value).toBe(SECTIONS.facts);
  });

  it('保存済みで未編集のときは保存が無効、編集後は有効になり、保存時に編集内容だけを渡す', () => {
    const { onSave } = renderDialog();
    const save = screen.getByRole('button', { name: '保存済み' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('確認したい根拠'), { target: { value: '数字と過去の決定' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    expect(onSave).toHaveBeenCalledWith({ ...SECTIONS, evidence: '数字と過去の決定' });
  });

  it('Word形式でダウンロードは、画面上の4項目と編集内容を渡す', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('合意したいこと'), { target: { value: '次回までに決める' } });
    fireEvent.click(screen.getByRole('button', { name: 'Word形式でダウンロード' }));

    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1));
    const [sections, fileName] = mockDownload.mock.calls[0] as unknown as [typeof SECTIONS, string];
    expect(sections).toEqual({ ...SECTIONS, agreement: '次回までに決める' });
    expect(fileName).toMatch(/^すり合わせ文_\d{8}\.docx$/);
  });

  it('未保存の変更があるまま閉じると確認し、キャンセルなら閉じない', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(screen.getByLabelText('事実'), { target: { value: '別の事実' } });
    jest.spyOn(window, 'confirm').mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('送信や外部共有の操作は表示されない', () => {
    renderDialog();
    expect(screen.queryByRole('button', { name: /送信|依頼|届ける|共有/ })).toBeNull();
  });
});
