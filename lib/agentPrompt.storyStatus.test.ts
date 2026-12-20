import { buildAgentSystemPrompt } from './agentPrompt';

const chapters = [{ title: '第1章 現状', body: '受注型の製造が中心。' }] as never;

describe('戦略ストーリーの確定版と下書きの区別', () => {
  it('labels a draft story as an unconfirmed draft when no confirmed version exists', () => {
    const p = buildAgentSystemPrompt({ finalStory: chapters } as never, [], chapters);
    expect(p).toContain('【戦略ストーリー要約（下書き・未確定。確定版ではないと明示して扱う）】');
    expect(p).not.toContain('【戦略ストーリー要約（確定版）】');
  });

  it('omits values, SWOT, revenue and the metric block for a member-visible strategy', () => {
    const member = buildAgentSystemPrompt({ visibility: 'member', mission: '地域の困りごとを技術で解決する', revenue: '12億円', strength: '加工技術' } as never, [], []);
    expect(member).not.toContain('MVV:');
    expect(member).not.toContain('SWOT:');
    expect(member).not.toContain('12億円');
    expect(member).not.toContain('企業価値5指標');
    const admin = buildAgentSystemPrompt({ mission: '地域の困りごとを技術で解決する' } as never, [], []);
    expect(admin).toContain('企業価値5指標');
  });

  it('labels the story as confirmed only when a confirmed version exists', () => {
    const s = { finalStory: chapters, finalStoryFinal: chapters } as never;
    const p = buildAgentSystemPrompt(s, [], chapters);
    expect(p).toContain('【戦略ストーリー要約（確定版）】');
    expect(p).not.toContain('下書き・未確定');
  });
});
