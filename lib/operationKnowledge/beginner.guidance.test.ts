import { buildOperationGuidance, classifyQuestion } from './guidance';
import { getOperation } from './lookup';

/* 初心者の質問による操作案内のテスト。
 * 期待値は、画面の実際の操作（ボタン名・欄名・画面の経路）を基準に手で定義している。 */

const SCREEN_PATH = { stage4: '/okr', stage5: '/execution', stage6: '/stage6' } as const;
const SURFACE_OF_SCREEN: Record<string, RegExp> = {
  stage4: /^(app\/okr\/|components\/okr\/)/,
  stage5: /^(app\/execution\/|components\/stage5\/)/,
  stage6: /^(app\/stage6\/|components\/stage6\/)/,
};
const FORBIDDEN_PHRASES = ['自動で確定', '自動的に確定', '自動で反映', '自動的に反映', '自動で金額', '確定されます', '代わりに確認'];

function operationLines(text: string): { label: string; id: string }[] {
  return [...text.matchAll(/^- 「(.+?)」（([a-z0-9.\-]+)）:/gm)].map((m) => ({ label: m[1], id: m[2] }));
}

describe('初心者の質問：操作案内の内容', () => {
  it.each([
    ['stage4', '財務効果の種類と単位の違いを教えて', ['「計算方式」', '「開始年月」']],
    ['stage4', '財務効果は何を入れればいいですか', ['「財務効果を設定する（STAGE6へ反映）」', '任意']],
    ['stage4', '確認済みとこの案を財務効果の候補にするの違いは何ですか', ['「計画を保存」']],
    ['stage4', '算定根拠はどう考えればいいですか', ['「財務効果を設定する（STAGE6へ反映）」']],
    ['stage4', 'この案を財務効果の候補にするとどうなりますか', ['「計画を保存」']],
    ['stage4', '金額が分からない施策はどうすればいいですか', ['任意', '入力不足のため未算定']],
    ['stage5', 'KRの実績はどこで入力しますか', ['「実績を保存」', '例（架空）']],
    ['stage6', '条件付きPLとCFの見方を教えて', ['「1. 目標に届くか」', '達成可能性']],
    ['stage6', '未算定と出たときはどうすればいいですか', ['「税率」']],
  ])('%s：「%s」に、正しい操作と説明を案内する', (screenId, query, expected) => {
    expect(classifyQuestion(query)).not.toBe('consult');
    const r = buildOperationGuidance({ screenId, query, role: 'member' });
    expect(r.text).toContain(SCREEN_PATH[screenId as keyof typeof SCREEN_PATH]);
    for (const needle of expected) {
      expect({ query, needle, found: r.text.includes(needle) }).toEqual({ query, needle, found: true });
    }
  });
});

describe('初心者の質問：安全・整合（存在しないボタン・勝手な確定を案内しない）', () => {
  const queries: [string, string][] = [
    ['stage4', '財務効果の種類と単位の違いを教えて'],
    ['stage4', '確認済みとこの案を財務効果の候補にするの違いは何ですか'],
    ['stage4', '算定根拠はどう考えればいいですか'],
    ['stage5', 'KRの実績はどこで入力しますか'],
    ['stage6', '条件付きPLとCFの見方を教えて'],
    ['stage6', '未算定と出たときはどうすればいいですか'],
  ];

  it.each(queries)('%s「%s」の案内は、登録済みの操作だけを、正しい画面で示す', (screenId, query) => {
    const r = buildOperationGuidance({ screenId, query, role: 'admin' });
    for (const { label, id } of operationLines(r.text)) {
      const op = getOperation(id);
      expect({ id, exists: op !== null, label }).toEqual({ id, exists: true, label });
      expect({ id, label: op?.label }).toEqual({ id, label });
      const surface = SURFACE_OF_SCREEN[op!.screenIds[0] ?? ''];
      // AI operations are initiated in the shared CEO chat and can target another stage.
      // Their source is therefore the chat approval card, while their target remains stage5.
      const sharedAiSurface = op!.operationId === 'common.ai-log-edit' && op!.source.file === 'components/CEOChatLogEditCard.tsx' || op!.operationId === 'common.ai-append-action' && op!.source.file === 'lib/aiOperations/stage4Client.ts' || op!.operationId === 'common.ai-loan-conditions' && op!.source.file === 'lib/aiOperations/stage6Input.ts' || op!.operationId === 'common.ai-scenario-compare' && op!.source.file === 'lib/aiOperations/stage6Compare.ts' || op!.operationId.startsWith('stage') && op!.operationId.includes('.ai-') && op!.source.file === 'components/CEOChatProposalCard.tsx';
      if (surface && !sharedAiSurface) expect({ id, file: op!.source.file, inSurface: surface.test(op!.source.file) }).toEqual({ id, file: op!.source.file, inSurface: true });
    }
  });

  it.each(queries)('%s「%s」の案内に、勝手な確定・反映を示す文言がない', (screenId, query) => {
    const r = buildOperationGuidance({ screenId, query, role: 'admin' });
    for (const phrase of FORBIDDEN_PHRASES) {
      expect({ query, phrase, found: r.text.includes(phrase) }).toEqual({ query, phrase, found: false });
    }
  });

  it('財務効果の反映は利用者が「計画を保存」で行うと書く（案内の手順に「自動」で反映させる記述がない）', () => {
    const r = buildOperationGuidance({ screenId: 'stage4', query: '財務効果を確認するにはどうすればいい？', role: 'admin' });
    const entry = getOperation('stage4.open-finance-effect');
    expect(entry).not.toBeNull();
    expect(entry!.steps.join('')).toContain('「計画を保存」');
    expect(entry!.steps.join('')).not.toContain('自動');
    expect(r.text).toContain('「計画を保存」');
  });
});

describe('初心者の質問：経営相談と操作案内を混同しない', () => {
  it.each([
    '売上を伸ばすには？',
    'この戦略で本当に売上が伸びるの？',
  ])('経営の悩み「%s」は、財務の操作案内にならない', (query) => {
    expect(classifyQuestion(query)).toBe('consult');
    expect(buildOperationGuidance({ screenId: 'stage4', query, role: 'admin' }).text).toBe('');
  });
});
