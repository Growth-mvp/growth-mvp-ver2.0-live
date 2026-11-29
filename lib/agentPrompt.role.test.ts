import agentPrompt, { CONSULT_BEHAVIOR, CONSULT_ROLE, buildAgentSystemPrompt } from './agentPrompt';

const LEGACY_ROLE_HEAD = 'あなたは経営者の参謀であり、経営の議論相手です。';
const LEGACY_BEHAVIOR_HEAD = '- 経験豊富な経営コンサルタントとして、経営者と対話する';

describe('通常の相談の役割定義と振る舞い', () => {
  it('役割定義は指定された文章である', () => {
    expect(CONSULT_ROLE.startsWith('【人柄（利用者との対話はすべて共通）】')).toBe(true);
    expect(CONSULT_ROLE).toContain('相手の発言から問題意識や具体的な事情を一つ拾い');
    expect(CONSULT_ROLE).toContain('受け止めは経営判断への同意ではない');
    expect(CONSULT_ROLE).toContain('御社');
  });

  it('役割定義を渡すと、先頭に新しい文章が入り、従来の役割定義は入らない', () => {
    const p = buildAgentSystemPrompt({} as any, [], [], CONSULT_ROLE);
    expect(p.startsWith(CONSULT_ROLE + '\n')).toBe(true);
    expect(p).not.toContain(LEGACY_ROLE_HEAD);
  });

  it('振る舞いを渡すと、通常相談の振る舞いに置き換わり、従来の振る舞いは入らない', () => {
    const p = buildAgentSystemPrompt({} as any, [], [], CONSULT_ROLE, CONSULT_BEHAVIOR);
    expect(p).toContain(CONSULT_BEHAVIOR);
    expect(p).not.toContain(LEGACY_BEHAVIOR_HEAD);
    expect(p).toContain('出所の説明は外部資料との違いや推定が必要な場合だけ「御社の登録データでは」と書く');
    expect(p).toContain('「STAGE1」「登録データ」「登録値」「計算値」などの内部の呼び名は回答に使わず');
    expect(p).toContain('【外部決算情報の扱い】');
    expect(p.split('【振る舞い規範】').length - 1).toBe(1);
  });

  it('振る舞いを渡さない既存の呼び出しは、従来の役割・振る舞いのまま', () => {
    const p = agentPrompt({} as any, [], []);
    expect(p.startsWith(LEGACY_ROLE_HEAD)).toBe(true);
    expect(p).toContain(LEGACY_BEHAVIOR_HEAD);
    expect(p).not.toContain('親しみやすく、気軽に何でも相談できる');
  });

  it('役割・振る舞い以外（会社情報・データの扱い）は変わらない', () => {
    const fromCompany = (x: string) => x.slice(x.indexOf('【会社の前提】'), x.indexOf('【振る舞い規範】'));
    expect(fromCompany(buildAgentSystemPrompt({} as any, [], [], CONSULT_ROLE, CONSULT_BEHAVIOR))).toBe(
      fromCompany(agentPrompt({} as any, [], []))
    );
  });
});
