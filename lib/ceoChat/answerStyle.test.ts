import { buildAnswerStyleBlock, decideAnswerStyle, isCapabilityQuestion, isServiceIntroRuleScope, isConsultDialogue, isManualAdvisorChat, isServiceIntroQuestion } from './answerStyle';

const MANUAL = {
  resolvedMode: 'advisor' as const,
  output: 'text' as const,
  insights: 'none' as const,
  hasCompanion: false,
  hasOperationGuidance: false,
};

describe('回答スタイルの判定', () => {
  it('業績の相談は会話型、履歴があれば前の会話を踏まえる会話型', () => {
    expect(decideAnswerStyle({ userText: 'うちの会社、どうやったら業績上がるの？', hasPriorAssistantTurn: false })).toBe('conversation');
    expect(decideAnswerStyle({ userText: '顧客別採算はまだ把握できていません', hasPriorAssistantTurn: true })).toBe('conversation_followup');
  });

  it('詳細分析・数値・施策・実行計画を明示的に求めた場合は詳細型', () => {
    expect(
      decideAnswerStyle({
        userText: '2030年度の業績目標について、数値・施策・実行計画を詳しく分析して',
        hasPriorAssistantTurn: true,
      })
    ).toBe('detailed');
  });
});

describe('回答スタイル指示の適用条件', () => {
  it('通常の手動チャットの advisor だけに適用する', () => {
    expect(isManualAdvisorChat(MANUAL)).toBe(true);
  });

  it('help・facilitator・JSON・自律伴走・操作案内・insights には適用しない', () => {
    expect(isManualAdvisorChat({ ...MANUAL, resolvedMode: 'help' })).toBe(false);
    expect(isManualAdvisorChat({ ...MANUAL, resolvedMode: 'facilitator' })).toBe(false);
    expect(isManualAdvisorChat({ ...MANUAL, output: 'json' })).toBe(false);
    expect(isManualAdvisorChat({ ...MANUAL, hasCompanion: true })).toBe(false);
    expect(isManualAdvisorChat({ ...MANUAL, hasOperationGuidance: true })).toBe(false);
    expect(isManualAdvisorChat({ ...MANUAL, insights: 'stage1' })).toBe(false);
  });
});

describe('人格・回答スタイルの適用条件（操作案内の有無で外さない）', () => {
  const CONSULT = { resolvedMode: 'advisor' as const, output: 'text' as const, insights: 'none' as const, hasCompanion: false };

  it('操作案内が付いても、通常の経営相談の人格・回答スタイルを適用する', () => {
    expect(isConsultDialogue(CONSULT)).toBe(true);
  });

  it('help・facilitator・JSON・自律伴走・insights には適用しない', () => {
    expect(isConsultDialogue({ ...CONSULT, resolvedMode: 'help' })).toBe(false);
    expect(isConsultDialogue({ ...CONSULT, resolvedMode: 'facilitator' })).toBe(false);
    expect(isConsultDialogue({ ...CONSULT, output: 'json' })).toBe(false);
    expect(isConsultDialogue({ ...CONSULT, hasCompanion: true })).toBe(false);
    expect(isConsultDialogue({ ...CONSULT, insights: 'stage1' })).toBe(false);
  });

  it('操作案内が付くときだけ、操作案内の手順を許す一文を加える', () => {
    expect(buildAnswerStyleBlock('conversation', { operationGuide: true })).toContain('操作案内の回答原則');
    expect(buildAnswerStyleBlock('conversation')).not.toContain('操作案内の回答原則');
  });
});

describe('回答スタイル指示の内容', () => {
  it('会話型は段落数を固定せず、報告書調を禁じ、問いは毎回返さない', () => {
    const block = buildAnswerStyleBlock('conversation');
    expect(block).toContain('【今回の回答スタイル：通常の経営相談】');
    expect(block).toContain('段落数は決めない');
    expect(block).toContain('「結論として」「重点は3つ」「まず90日間で」');
    expect(block).not.toContain('最初の一文で相手の言葉や問題意識を受け止める');
    expect(block).toContain('「うちの会社を良くするには」のような幅広い相談');
    expect(block).toContain('毎回は問わない');
    expect(block).not.toContain('2〜4段落');
    expect(block).not.toContain('1つ返す');
    expect(block).not.toContain('前の会話を踏まえ');
  });

  it('簡単な質問は結論を最初の一文に置き、段階の一覧を関係なく並べない', () => {
    const block = buildAnswerStyleBlock('conversation');
    expect(block).toContain('簡単な質問（確認や一言で答えられる問い）には、結論を最初の一文に書き、短い会話文で答える。');
    expect(block).toContain('STAGE1〜6などの段階は、相談の解決に役立つときは自然に紹介してよい');
  });

  it('詳細な回答も、最初の一文に結論を書く（音声の要点読み上げに使う）', () => {
    expect(buildAnswerStyleBlock('detailed')).toContain('回答の最初の一文に結論を書く');
  });

  it('前の会話がある会話型は、返答を受けて議論を深める指示を含む', () => {
    const block = buildAnswerStyleBlock('conversation_followup');
    expect(block).toContain('前の会話を踏まえ');
    expect(block).toContain('最初から分析を繰り返さない');
  });

  it('詳細型は詳しい回答を維持し、会話型の段落制限を含まない', () => {
    const block = buildAnswerStyleBlock('detailed');
    expect(block).toContain('従来どおり十分に詳しく回答する');
    expect(block).not.toContain('2〜4段落');
  });

  it('会話型は、受け止めを人柄の定義に任せ、事情が足りない時だけ問いを1つ添える', () => {
    const block = buildAnswerStyleBlock('conversation');
    expect(block).not.toContain('最初の一文で相手の言葉や問題意識を受け止める');
    expect(block).toContain('自然な問いを1つだけ添える');
    expect(block).toContain('問い返しでかわさず');
  });

  it('会話型は一度に全部を説明せず、次の一歩と見出しを絞る', () => {
    const block = buildAnswerStyleBlock('conversation');
    expect(block).toContain('見出しは使わない');
    expect(block).toContain('一度の回答で分析・施策・実行計画をすべて説明しない');
    expect(block).toContain('次の一歩（手順や行動）は、相手が求めた場合か判断に必要な場合だけ1つ示す');
    expect(block).toContain('機能の活用の提案は、この規則の対象外');
  });

  it('共通原則は agentPrompt 側に一本化し、回答スタイル指示には重複させない', () => {
    for (const style of ['conversation', 'conversation_followup', 'repeat', 'objection', 'detailed'] as const) {
      const block = buildAnswerStyleBlock(style);
      expect(block).not.toContain('事実と仮説の区別');
      expect(block).not.toContain('個別の案件が赤字');
      expect(block).not.toContain('推測ですが');
    }
  });

  it('共通の会話規則は、どの会話型でも1回だけ書く（指示を重複させない）', () => {
    for (const style of ['conversation', 'conversation_followup', 'repeat', 'objection'] as const) {
      const block = buildAnswerStyleBlock(style);
      expect(block.split('見出しは使わない').length - 1).toBe(1);
    }
  });
});

describe('同じ質問の繰り返し・制約や異議の判定', () => {
  const Q = 'うちの会社、どうやったら業績上がるの？';

  it('前の発言と同じ質問（句読点・空白の差は無視）は、繰り返しとして扱う', () => {
    expect(
      decideAnswerStyle({ userText: 'うちの会社どうやったら業績上がるの', hasPriorAssistantTurn: true, priorUserTexts: [Q] })
    ).toBe('repeat');
  });

  it('前回の回答がなければ、同じ文でも繰り返しとはしない', () => {
    expect(decideAnswerStyle({ userText: Q, hasPriorAssistantTurn: false, priorUserTexts: [Q] })).toBe('conversation');
  });

  it('「でも、それは現実的ではない」は異議として扱う', () => {
    expect(
      decideAnswerStyle({ userText: 'でも、それは現実的ではない', hasPriorAssistantTurn: true, priorUserTexts: [Q] })
    ).toBe('objection');
  });

  it('制約（時間・人手・予算がない）も、新しい判断条件として異議と同じ扱いにする', () => {
    expect(
      decideAnswerStyle({
        userText: '顧客別採算は分からないし、原価計算に時間もかけられないんだよ',
        hasPriorAssistantTurn: true,
      })
    ).toBe('objection');
  });

  it('異議の判定より、詳細分析の明示的な依頼を優先する', () => {
    expect(
      decideAnswerStyle({ userText: 'でも、数値と実行計画を詳しく出して', hasPriorAssistantTurn: true, priorUserTexts: [Q] })
    ).toBe('detailed');
  });

  it('繰り返し・異議の指示は、それぞれ固有の指示を持ち、互いに混ざらない', () => {
    const repeat = buildAnswerStyleBlock('repeat');
    const objection = buildAnswerStyleBlock('objection');
    expect(repeat).toContain('前回と同じ説明は繰り返さない');
    expect(repeat).toContain('繰り返しだけを不満と決めつけない');
    expect(repeat).not.toContain('新しい判断条件');
    expect(objection).toContain('新しい判断条件として扱う');
    expect(objection).toContain('前の提案が成り立たないなら');
    expect(objection).not.toContain('前回と同じ説明は繰り返さない');
  });
});

describe('自己紹介・サービス説明の質問は、専属コンサルタントとしての回答方針を加える', () => {
  it.each([
    'あなたは何者ですか？',
    'わたしはあなたからどんなコンサルティングサービスを受けられるのですか？',
    '他のコンサルタントとは何が違うの？',
    '普通の経営コンサルタントとの違いは何ですか？',
    'GROWTH SHIFTとは何ですか？',
    '普通のChatGPTとは何が違うのですか？',
    '私の会社をどう成長させてくれるのですか？',
    '私は部門責任者ですが、あなたは私に何をしてくれますか？',
    'あなたは何ができますか？',
    'AI経営コンサルタントさんは、何をしてくれるの？',
    'あなたは私にどんな支援をしてくれるの？',
    'あなたに聞かなくても、CHATGPTに聞けばいいのでは？',
    'ChatGPTに聞けば十分では？',
    '普通のAIとは何が違うの？',
    'あなたを使うメリットは何ですか？',
    'GROWTH SHIFTの強みは何ですか？',
    'あなたは相談や助言だけでなく、実際に戦略や実行計画を作成したり、登録内容を変更したりすることもできるのですか？',
    '役割としては何なの',
    'あなたは一般的なChatGPTと何が違うの？',
    'GROWTH SHIFTのすべての機能を活用して、私にどのような経営コンサルティングを提供できるのか、具体的に教えてください。',
  ])('%s', (q) => {
    expect(isServiceIntroQuestion(q)).toBe(true);
    const block = buildAnswerStyleBlock('conversation', { serviceIntro: true });
    expect(block).toContain('専属のAI経営コンサルタント');
    expect(block).toContain('機能の一覧や手順は並べず');
  });

  it.each([
    '競合他社と御社は何が違うと思いますか？',
    '新規事業ではどんなサービスを提供すべきですか？',
    '社員にChatGPTを活用させるべきでしょうか？',
    '管理職は社員にどんな支援をすべきでしょうか？',
    'あなたに任せておけば業績は上がりますか？',
    'GROWTH SHIFTの財務データはどこに入力しますか？',
    'STAGE3では何をしますか？',
    '勝ち筋とは何か？',
    'ChatGPTを使った新規事業を考えたい。',
    'プロジェクトが思うように進まない。',
    '他部門の戦略について教えて。',
    'STAGE4の入力方法を教えて。',
    '我が社のサービスは競合と何が違うのか？',
    '私は何を優先して仕事をすべきか？',
    'あなたは私の仕事をどう理解していますか？',
    '新規事業に投資すべきか？',
    '最近の業界動向を教えて。',
    '部門の役割は何ですか？',
    '実行計画を作成してもらえますか？',
  ])('通常の相談・操作の質問は加えない: %s', (q) => {
    expect(isServiceIntroQuestion(q)).toBe(false);
    expect(buildAnswerStyleBlock('conversation')).not.toContain('専属のAI経営コンサルタント');
  });
});

describe('サービス説明の規則（7a31fbaeの適用範囲に戻した状態）', () => {
  const SERVICE = buildAnswerStyleBlock('conversation', { serviceIntro: true });

  it('専属のAI経営コンサルタントとして、機能の一覧を並べず、価値を事実に即して伝える', () => {
    expect(SERVICE).toContain('専属AI経営コンサルタントとして');
    expect(SERVICE).toContain('機能の一覧や手順は並べず');
    expect(SERVICE).toContain('専属のAI経営コンサルタント、すべての企業と社員への支援');
    expect(SERVICE).toContain('毎回必ず説明しない');
  });

  it('共有の注意は、尋ねられたときだけ正確に答え、注意書きとして添えない', () => {
    expect(SERVICE).toContain('相手が尋ねたときだけ正確に答える');
    expect(SERVICE).toContain('注意書きとして添えない');
  });

  it('業績の保証と、実装されていない機能の説明を禁じる', () => {
    expect(SERVICE).toContain('業績の向上を保証しない');
    expect(SERVICE).toContain('実装されていない機能や、本人の権限外の操作を、できると説明しない');
  });

  it('登録内容の変更を尋ねられたときだけ、STAGE1〜6の変更範囲と承認の要否を加える', () => {
    const change = buildAnswerStyleBlock('conversation', { capabilityChange: true });
    expect(change).toContain('チャットで登録内容を変更できるかを問われたら');
    expect(change).toContain('STAGE5は財務実績・KPI実績・進捗メモ');
    expect(change).toContain('借入の追加・削除や返済方式の変更もできないと伝える');
    expect(change).toContain('採用と全社戦略の確定は、チャットで案を作り、承認カードで本人が承認して行う');
    expect(change).toContain('実行の開始と部門の戦略書の確定は、チャットではできず、各画面で本人が行う');
    expect(buildAnswerStyleBlock('conversation')).not.toContain('チャットで登録内容を変更できるかを問われたら');
  });

  it('能力を尋ねる質問は判定し、製品の定義を尋ねる質問は含めない', () => {
    expect(isCapabilityQuestion('あなたは何をしてくれるの？')).toBe(true);
    expect(isCapabilityQuestion('役割としては何なの')).toBe(true);
    expect(isCapabilityQuestion('GROWTH SHIFTとは何ですか？')).toBe(false);
  });

  it('規則の適用は7a31fbaeの範囲に限り、役割・他のコンサルタント・ChatGPTとの違いには入れない', () => {
    expect(isServiceIntroRuleScope('あなたは何をしてくれるの？')).toBe(true);
    expect(isServiceIntroRuleScope('私はあなたからどんなコンサルティングサービスを受けられるのですか？')).toBe(true);
    expect(isServiceIntroRuleScope('役割としては何なの')).toBe(false);
    expect(isServiceIntroRuleScope('他のコンサルタントとは何が違うの？')).toBe(false);
    expect(isServiceIntroRuleScope('あなたは一般的なChatGPTと何が違うの？')).toBe(false);
    expect(isCapabilityQuestion('役割としては何なの')).toBe(true);
  });

  it('サービス説明の規則は、サービス説明の質問のときだけ加える', () => {
    expect(buildAnswerStyleBlock('conversation')).not.toContain('機能の一覧や手順は並べず');
    expect(buildAnswerStyleBlock('conversation_followup')).not.toContain('機能の一覧や手順は並べず');
  });

  it('詳細型は、サービス説明の規則を入れず、変更範囲の規則だけを必要なときに加える', () => {
    expect(buildAnswerStyleBlock('detailed', { serviceIntro: true })).toContain('従来どおり十分に詳しく回答する');
    expect(buildAnswerStyleBlock('detailed', { serviceIntro: true })).not.toContain('機能の一覧や手順は並べず');
    expect(buildAnswerStyleBlock('detailed', { capabilityChange: true })).toContain('チャットで登録内容を変更できるかを問われたら');
  });
});
