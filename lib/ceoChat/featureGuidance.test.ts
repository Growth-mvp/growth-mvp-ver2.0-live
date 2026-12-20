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

  it('コンサルタントの役割と、①②③の判断を示す', () => {
    expect(block).toContain('相談者の問題解決を支援することです');
    expect(block).toContain('③STAGE1〜6または組織変革ルームの活用によって');
    expect(block).toContain('③が明確に有効で、相談者が次のいずれかを望んでいる場合に限る');
    expect(block).toContain('組織に伝えたい、他部署と話し合いたい、具体的な改善活動を進めたい');
  });

  it('単に話を聞いてほしい・気持ちを整理したい相談では、組織変革ルームを提案せず対話で完結させる', () => {
    expect(block).toContain('相談者が単に話を聞いてほしい、気持ちを整理したい、考えを言葉にしたいだけなら、組織変革ルームを提案せず');
    expect(block).not.toContain('組織変革ルームが選択肢になる');
  });

  it('提案を問いより優先してよく、締めくくりの形式を固定しない', () => {
    expect(block).toContain('提案は、回答末尾の問いかけより優先してよい');
    expect(block).toContain('締めくくりの形式は固定しない');
  });

  it('原因の特定や利用者の質問を待たず、操作だけの質問や挨拶では提案しない', () => {
    expect(block).toContain('原因の完全な特定や、機能利用の質問を待たない');
    expect(block).toContain('操作の手順だけを尋ねられた場合や、挨拶・一般的な知識の質問では提案しない');
  });

  it('匿名性を保証せず、共有を勧めない', () => {
    expect(block).toContain('氏名を伏せた場合は管理者の画面に入力者の氏名は表示されない');
    expect(block).toContain('管理者に届ける内容そのものは管理者が見られる');
    expect(block).not.toContain('匿名が確実に守られるとは言えない');
    expect(block).toContain('共有を勧めたり');
    expect(block).toContain('管理者に相談者の情報が見える場合がある');
    expect(block).not.toContain('匿名で安全');
  });

  it('共有の注意は、共有や見え方を気にしている相談者に限って伝え、一般的な提案には添えない', () => {
    expect(block).toContain('相談者が会社や上司への共有、または管理者からの見え方を気にしている場合に限り');
    expect(block).toContain('一般的な提案や説明では、この注意を添えない');
    expect(block).not.toContain('提案するときは、共有すると管理者に相談者の情報が見える場合があることを一言添える');
  });

  it('担当者の進捗メモ登録を、STAGE5の説明に含める', () => {
    expect(block).toContain('担当者は本人が担当する施策の進捗メモを登録でき');
  });

  it('画面を開くことと、相談内容の転記・保存・共有を、本人の同意で区別する', () => {
    expect(block).toContain('画面を開くのは本人が同意したときだけ');
    expect(block).toContain('本人の同意なく転記・保存・共有しない');
  });

  it('既存の操作提案・操作代行を優先し、機能案内で抑制しない', () => {
    expect(block).toContain('既存の操作提案や操作代行の適用条件を満たす場合は、その規則を優先する');
    expect(block).toContain('重複する一般的な機能案内を追加する必要はない');
  });

  it('断られた提案は繰り返さない', () => {
    expect(block).toContain('相手が断った提案は、その後繰り返さない');
  });
});
