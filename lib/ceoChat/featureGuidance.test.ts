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

  it('提案の頻度と断られた後の扱いを定める', () => {
    expect(block).toContain('同じ機能を繰り返し勧めない');
    expect(block).toContain('相手が断ったら');
  });
});
