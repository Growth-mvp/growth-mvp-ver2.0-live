import { buildAgentSystemPrompt } from './agentPrompt';

const chapters = [{ title: '第1章 現状', body: '受注型の製造が中心。' }] as never;

describe('戦略ストーリーの確定版と下書きの区別', () => {
  it('labels a draft story as an unconfirmed draft when no confirmed version exists', () => {
    const p = buildAgentSystemPrompt({ finalStory: chapters } as never, [], chapters);
    expect(p).toContain('【戦略ストーリー要約（下書き・未確定。確定版ではないと明示して扱う）】');
    expect(p).not.toContain('【戦略ストーリー要約（確定版）】');
  });

  it('shares the company management information with the model and states what each item is', () => {
    const p = buildAgentSystemPrompt({ mission: '地域の困りごとを技術で解決する', revenue: '12億円', strength: '加工技術' } as never, [], []);
    expect(p).toContain('MVV（経営理念・ビジョン・価値観。STAGE2の登録値）: M=地域の困りごとを技術で解決する');
    expect(p).toContain('売上:12億円（STAGE1の登録値・実績）');
    expect(p).toContain('SWOT（STAGE2の分析。検討中の内容を含む）: S=加工技術');
    expect(p).toContain('企業価値5指標');
  });

  it('labels the story as confirmed only when a confirmed version exists', () => {
    const s = { finalStory: chapters, finalStoryFinal: chapters } as never;
    const p = buildAgentSystemPrompt(s, [], chapters);
    expect(p).toContain('【戦略ストーリー要約（確定版）】');
    expect(p).not.toContain('下書き・未確定');
  });
});
