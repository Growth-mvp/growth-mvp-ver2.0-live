/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/components/ui/AiProcessingStatus', () => ({
  AiProcessingBar: () => null,
}));

const OrgAlignmentFixedIntakeForm = require('./OrgAlignmentFixedIntakeForm').default as typeof import('./OrgAlignmentFixedIntakeForm').default;

describe('社員の入力フォーム：「何が起きましたか？」だけを必須にする', () => {
  it('何が起きたかが空のあいだは、整理のボタンを押せない', () => {
    render(<OrgAlignmentFixedIntakeForm onSubmit={jest.fn()} />);
    const button = screen.getByRole('button', { name: 'この内容で認識のズレを整理する' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('AIに送られることと、届けるまで管理者には届かないことを、ボタンの前で説明する', () => {
    render(<OrgAlignmentFixedIntakeForm onSubmit={jest.fn()} />);
    expect(screen.getByText(/入力内容はAIに送られ/)).toBeTruthy();
    expect(screen.getByText(/本人専用履歴に保存され/)).toBeTruthy();
    expect(screen.getByText(/管理者には届きません/)).toBeTruthy();
  });

  it('何が起きたかだけを入力すれば送信でき、氏名の扱いは既定の「伏せる」で渡される', async () => {
    const onSubmit = jest.fn(async (_data: any) => undefined);
    render(<OrgAlignmentFixedIntakeForm onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/何が起きましたか/), {
      target: { value: '先月の面談で、売上の話だけが出た' },
    });
    const button = screen.getByRole('button', { name: 'この内容で認識のズレを整理する' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      situationText: '先月の面談で、売上の話だけが出た',
      visibilityMode: 'anonymous',
    });
  });

  it('共有範囲の選択は入力画面に出さない（送信内容の確認の段階で選ぶ）', () => {
    render(<OrgAlignmentFixedIntakeForm onSubmit={jest.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
