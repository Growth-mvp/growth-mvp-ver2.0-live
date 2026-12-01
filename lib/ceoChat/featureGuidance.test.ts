import { buildFeatureGuidanceBlock, FEATURE_GUIDANCE_MARK } from './featureGuidance';
import { findScreenById } from '@/lib/screens/screenRegistry';

describe('相談経路の機能案内ブロック', () => {
  const block = buildFeatureGuidanceBlock();

  it('見出しで始まり、STAGE1〜6と組織変革ルームを登録画面の名称で示す', () => {
    expect(block.startsWith(FEATURE_GUIDANCE_MARK)).toBe(true);
    for (const id of ['stage1', 'stage2', 'stage3', 'stage4', 'stage5', 'stage6', 'org-personal']) {
      const screen = findScreenById(id);
      expect(screen).not.toBeNull();
      expect(block).toContain(`- ${screen!.label}：`);
    }
    expect(block).not.toContain('（/');
  });

  it('匿名性を保証せず、共有を勧めない', () => {
    expect(block).toContain('匿名が確実に守られるとは言えない');
    expect(block).toContain('共有を勧めたり');
    expect(block).not.toContain('匿名で安全');
  });

  it('見解を先に示し、原因の特定を待たずに提案できる', () => {
    expect(block).toContain('まず相談に対する自分の見解を示し');
    expect(block).toContain('原因が完全に特定できるまで提案を待たない');
    expect(block).not.toContain('問題が分かってから一つだけ提案');
  });

  it('画面を開くことと、相談内容の転記・保存・共有を、本人の同意で区別する', () => {
    expect(block).toContain('画面を開くのは、本人が同意したときだけ');
    expect(block).toContain('本人の同意なく転記・保存・共有しない');
  });

  it('提案の頻度と断られた後の扱いを定める', () => {
    expect(block).toContain('同じ機能を繰り返し勧めない');
    expect(block).toContain('相手が断ったら');
  });
});
