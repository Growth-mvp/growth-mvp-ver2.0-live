/**
 * @jest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import { AiProcessingDock } from './AiProcessingStatus';
import { beginAiProcess, clearAiProcesses, endAiProcess } from '@/store/aiProcessingStore';

afterEach(() => {
  clearAiProcesses();
});

describe('処理中の固定表示（AiProcessingDock）', () => {
  it('処理中のときだけ表示し、処理が終われば消える', () => {
    const { container } = render(<AiProcessingDock belowMobileHeader={false} />);
    expect(container.innerHTML).toBe('');

    let id = '';
    act(() => {
      id = beginAiProcess('stage3.analyze', '部門間の調整を分析しています…', 'analyze');
    });
    expect(screen.getByText('部門間の調整を分析しています…')).toBeTruthy();

    act(() => {
      endAiProcess(id, 'ok');
    });
    expect(container.innerHTML).toBe('');
  });

  it('失敗で終わった処理も残らない', () => {
    const { container } = render(<AiProcessingDock belowMobileHeader={true} />);
    let id = '';
    act(() => {
      id = beginAiProcess('stage3.regenerate', '採用した調整案を反映した変更案を作成しています…', 'generate');
    });
    act(() => {
      endAiProcess(id, 'error');
    });
    expect(container.innerHTML).toBe('');
  });

  it('モバイルのヘッダーの下に置く（xl未満で固定ヘッダーの高さ分だけ下げる）', () => {
    act(() => {
      beginAiProcess('stage3.verify', '調整後の計画の整合性を再検証しています…', 'analyze');
    });
    const { container } = render(<AiProcessingDock belowMobileHeader={true} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('absolute');
    expect(wrapper.className).toContain('top-[4.25rem]');
    expect(wrapper.className).toContain('xl:top-0');
  });

  it('スクロール領域の外側に重ね、渡された左右の余白（サイドバー・右パネルの幅）に合わせる', () => {
    act(() => {
      beginAiProcess('stage3.verify', '調整後の計画の整合性を再検証しています…', 'analyze');
    });
    const { container } = render(
      <AiProcessingDock belowMobileHeader={false} style={{ marginLeft: '16rem', marginRight: '24rem' }} />,
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).not.toContain('sticky');
    expect(wrapper.style.marginLeft).toBe('16rem');
    expect(wrapper.style.marginRight).toBe('24rem');
  });
});
