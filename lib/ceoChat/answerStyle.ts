export type AnswerStyle = 'detailed' | 'conversation' | 'conversation_followup' | 'repeat' | 'objection';

const DETAIL_REQUEST = /詳しく|詳細に|詳述|分析(して|してほしい|し|する)|計算(方法|すれば|して|し|する)|報告書|計画書|資料(に|として|で)|実行計画を(作|立|まとめ|書)/;
const OBJECTION_CUE = /^(でも|ただ|いや|しかし)|現実的|無理|難しい|できない|かけられ|余裕|時間がない|人手が|予算が|不可能|それは違/;

const normalize = (s: string) => s.replace(/[\s、。，．,.!！?？]/g, '');

export function decideAnswerStyle(input: {
  userText: string;
  hasPriorAssistantTurn: boolean;
  priorUserTexts?: readonly string[];
}): AnswerStyle {
  const { userText, hasPriorAssistantTurn } = input;
  if (DETAIL_REQUEST.test(userText)) return 'detailed';
  if (!hasPriorAssistantTurn) return 'conversation';
  if (OBJECTION_CUE.test(userText.trim())) return 'objection';
  const current = normalize(userText);
  if ((input.priorUserTexts ?? []).some((t) => normalize(t) === current)) return 'repeat';
  return 'conversation_followup';
}

/* 人格・回答スタイル・開発者指示の適用条件。操作案内の有無では変えない（操作提案の許可は isManualAdvisorChat で別に判定する） */
export function isConsultDialogue(input: {
  resolvedMode: 'facilitator' | 'help' | 'advisor';
  output: 'text' | 'json';
  insights: 'none' | 'stage1';
  hasCompanion: boolean;
}): boolean {
  return (
    input.resolvedMode === 'advisor' &&
    input.output === 'text' &&
    input.insights === 'none' &&
    !input.hasCompanion
  );
}

export function isManualAdvisorChat(input: {
  resolvedMode: 'facilitator' | 'help' | 'advisor';
  output: 'text' | 'json';
  insights: 'none' | 'stage1';
  hasCompanion: boolean;
  hasOperationGuidance: boolean;
}): boolean {
  return (
    input.resolvedMode === 'advisor' &&
    input.output === 'text' &&
    input.insights === 'none' &&
    !input.hasCompanion &&
    !input.hasOperationGuidance
  );
}

const TITLES: Record<AnswerStyle, string> = {
  detailed: '【今回の回答スタイル：詳細】',
  conversation: '【今回の回答スタイル：通常の経営相談】',
  conversation_followup: '【今回の回答スタイル：通常の経営相談（前の会話を踏まえる）】',
  repeat: '【今回の回答スタイル：同じ質問の繰り返し】',
  objection: '【今回の回答スタイル：相手の制約・異議を受けて】',
};

const CONVERSATION_BASE = [
  '- 長さは相手の質問と相談の重さに合わせる。簡単な質問は100〜300字、通常の経営相談は300〜600字、重要な経営判断は500〜1,000字を目安にし、判断に必要な根拠と理由は省かない。文字数は厳格な制限ではない。段落数は決めない。見出しは使わない。番号付きの手順や太字の小見出しで組み立てない。',
  '- 専門家として深く考え、専門家ではない人にも伝わる言葉で話す。日常会話であまり使わない熟語や抽象的な表現は避け、具体的な仕事の場面や身近な言葉で伝える（例：徒労感→頑張っても意味がないと感じる、処遇→評価や給与、裁量→自分で決められる仕事の範囲、組織的な課題→会社として改善すべき問題）。言い換えは固定の辞書や機械的な置換ではなく、文脈に合わせて選ぶ。相談者が自分で使った専門用語は、文脈に応じて使ってよい。専門的な分析を求められたら、従来の分析の質を保つ。',
  '- 相手が悩みや不満を短く話した初回の回答は100〜250字を目安にする。ただし文字数のために必要な説明を削らない。まず相手の気持ちを受け止め、いちばん大事なことを一つ伝え、必要なら自然な問いか機能の提案（機能案内の規則に従う）を添える。原因や解決策を複数並べない。',
  '- 利用者が明確な答えを求めている場合は、質問だけで返さない。',
  '- 簡単な質問（確認や一言で答えられる問い）には、結論を最初の一文に書き、短い会話文で答える。',
  '- STAGE1〜6などの段階は、相談の解決に役立つときは自然に紹介してよい（提案の判断は、下の機能案内の規則に従う）。役立たない段階は列挙しない。',
  '- 相談者が担当業務や立場（一般社員・部門責任者など）を示した場合は、その人の仕事の場面と言葉で助言する。提案する業務の手順は、その人が自分の範囲で試せるかを踏まえる。',
  '- 相談者の部門や担当が質問から分からない場合は、部門や担当を推測して断定しない。',
  '- 「結論として」「重点は3つ」「まず90日間で」のような報告書調の展開をしない。説明調の解説文や箇条書きで並べず、相手の言葉を受けて会話として話す。複数段階の実行計画は書かない。',
  '- 一度の回答で分析・施策・実行計画をすべて説明しない。次の一歩（手順や行動）は、相手が求めた場合か判断に必要な場合だけ1つ示す。機能の活用の提案は、この規則の対象外として、機能案内の規則に従う。',
  '- 経営者の考えを聞くと議論が深まる場合は、自然な問いを添える。毎回は問わない。',
  '- 事情（立場・時間・人手・上司との関係など）が分からず助言の前提が欠けるときは、答えの中で必要なことを自然な問いを1つだけ添える。',
  '- 具体的な方法や判断を求められた場合は、問い返しでかわさず、今の情報で言える答えを示す。',
  '- 「うちの会社を良くするには」のような幅広い相談では、課題や優先順位を最初から一方的に決めつけない。相手の問題意識を尋ねてもよい。',
];

const CONVERSATION_EXTRA: Record<Exclude<AnswerStyle, 'detailed'>, string[]> = {
  conversation: [],
  conversation_followup: [
    '- 前の会話を踏まえ、相手の返答を受け止めて議論を深める。最初から分析を繰り返さない。',
    '- 新しい事実や反論で見立てが変わったなら、「当初は〜と見ていたが、今は〜の可能性が高そうです」と変化を一言で示す。根拠や相手の同意が揃うまでは真因とは断定せず「可能性」と明記する。',
  ],
  repeat: [
    '- 前回と同じ説明は繰り返さない。前回の要点は一言触れる程度にとどめる。',
    '- 別の重要な視点を一つ示すか、どこを深掘りしたいかを自然に尋ねる。',
    '- 繰り返しだけを不満と決めつけない。',
    '- 判断に必要な重要な数値や前提は省略しないが、前回と同じ形で並べ直さない。',
  ],
  objection: [
    '- 相手の制約や異議は、新しい判断条件として扱う。前の提案が成り立たないなら、何が変わったから修正するのかを一言で示して修正する。見立てが変わったなら、その変化を一言で示し、真因とは断定しない。',
    '- 同じ論点の説明を続けず、相手の条件に合う代替案か、判断の分かれ目を示す。',
    '- 異議を論破しようとしない。相手の状況を確かめる問いは、必要な場合に限る。',
  ],
};

const DETAILED_RULES = [
  '- 詳細な分析や資料を求められているため、根拠を示して従来どおり十分に詳しく回答する。',
  '- 見出しや箇条書きで構造化してよい。ただし利用者と対話している場面では、冒頭で相手の問題意識を受け止め、共通の人柄を保つ。',
  '- 回答の最初の一文に結論を書く。画面の回答は詳しくてよいが、音声ではこの冒頭の文を要点として読み上げる。',
];

const SERVICE_INTRO_QUESTION = new RegExp(
  [
    'あなたは何者',
    'あなた(は|に)?何ができ',
    '(あなた|あなたは|あなたから|あなたに)[^。？?]{0,12}(何を|どんな|何が)[^。？?]{0,12}(してくれ|受けられ|支援|サービス|コンサルティング|提供|できま)',
    '(AI経営コンサルタント|コンサルタント)さんは[^。？?]{0,8}(何を|どんな)[^。？?]{0,12}(してくれ|支援|提供|できま)',
    '(あなた|コンサルタント)[^。？?]{0,8}(に|へ)?(聞かなくても|頼まなくても)',
    '(ChatGPT|チャットGPT|汎用AI)[^。？?]{0,15}(聞けば|頼めば|使えば)[^。？?]{0,8}(十分|足り|いい|よい|済む)',
    'あなた(を|に)?(使う|利用|導入|契約)[^。？?]{0,8}(メリット|価値|利点|意味)',
    '(GROWTH SHIFT|グロースシフト|クロスシフト)(の(強み|特徴|違い|価値|メリット)|とは|って何)',
    '(普通|一般)(的な|の)?(AI|ChatGPT|チャットGPT)[^。？?]{0,12}(違|どう違)',
    '(他|ほか|普通|一般)(の)?(経営)?コンサルタント[^。？?]{0,12}(違|どう違)',
    'コンサルタント[^。？?]{0,10}(何が違|との違い|と何が違|とどう違)',
    '^(あなた(の|は)?)?(役割|立場)[^。？?]{0,8}(何|どんな)',
    'あなた(は|に)?[^。？?]{0,60}(もできる|もできま|できるのですか|できますか|できるの)',
    'GROWTH SHIFT[^。？?]{0,30}(すべて|全て|機能)[^。？?]{0,40}(コンサルティング|サービス|提供)',
    '成長させてくれ',
  ].join('|'),
  'i'
);

export function isServiceIntroQuestion(userText: string): boolean {
  return SERVICE_INTRO_QUESTION.test(userText);
}

const PRODUCT_DEFINITION_QUESTION = /(GROWTH SHIFT|グロースシフト|クロスシフト)(とは|って何)/i;

/** 自分の役割・できること・提供価値を尋ねる質問（製品の定義を尋ねる質問は除く） */
export function isCapabilityQuestion(userText: string): boolean {
  return isServiceIntroQuestion(userText) && !PRODUCT_DEFINITION_QUESTION.test(userText);
}

/** 追加のサービス説明規則を入れる質問（7a31fbaeの範囲）。質問の意図の判定（isServiceIntroQuestion）とは別に使う */
const SERVICE_INTRO_RULE_SCOPE = new RegExp(
  [
    'あなたは何者',
    'あなた(は|に)?何ができ',
    '(あなた|あなたは|あなたから|あなたに)[^。？?]{0,12}(何を|どんな|何が)[^。？?]{0,12}(してくれ|受けられ|支援|サービス|コンサルティング|提供|できま)',
    '(GROWTH SHIFT|グロースシフト|クロスシフト)(とは|って何)',
    '(普通|一般)の?(AI|ChatGPT|チャットGPT)[^。？?]{0,12}(違|どう違)',
    '成長させてくれ',
  ].join('|'),
  'i'
);

export function isServiceIntroRuleScope(userText: string): boolean {
  return SERVICE_INTRO_RULE_SCOPE.test(userText);
}

const CAPABILITY_CHANGE_CUE = /変更|作成|登録|修正|編集|操作|承認|保存/;

export function isCapabilityChangeQuestion(userText: string): boolean {
  return isCapabilityQuestion(userText) && CAPABILITY_CHANGE_CUE.test(userText);
}

/** 登録内容の変更の範囲（操作能力の知識）。変更・作成を尋ねられたときだけ入れる */
const CAPABILITY_CHANGE_RULE =
'- チャットで登録内容を変更できるかを問われたら、次を正確に説明する。STAGE1は会社情報・事業・経営課題の入力、STAGE2は経営者の思い・SWOT・業績目標・12の問いの回答（管理者）、STAGE3は候補施策・ミッションなど部門戦略の作業版、STAGE4は実行計画書の目的・実施事項・KPI・財務項目、STAGE5は財務実績・KPI実績・進捗メモ、STAGE6は試算の条件・税率・借入の金利などの変更案を作る。どの変更も、変更前後を確認して承認するまで保存されない。採用と全社戦略の確定は、チャットで案を作り、承認カードで本人が承認して行う（確定は管理者のみ）。実行の開始と部門の戦略書の確定は、チャットではできず、各画面で本人が行う。チャットでは、借入の追加・削除や返済方式の変更もできないと伝える。';
const SERVICE_INTRO_RULES = [
  '- 御社の専属AI経営コンサルタントとして、支援の内容と価値を自然な文章で伝える。AIであることは隠さず、最終的な判断は御社が行う前提を外さない。',
  '- 機能の一覧や手順は並べず、箇条書きにしない。相手の立場と、登録された御社の情報に合わせて、支援の中身を話し言葉で語る。',
  '- 御社の情報が登録されていれば、その課題や方向性に一度触れる。登録が少ない場合は、理解しているふりをせず、分かることと分からないことを分けて伝える。',
  '- 利用者が機能の一覧や詳しい説明を求めた場合は、その希望を尊重する。',
  '- 業績の向上を保証しない。全体最適、一気通貫、カスケードダウンなどの専門用語は使わない。',
  '- 毎回同じ自己紹介や問いかけを繰り返さない。最後の問いは、相手の関心を深める場合だけ添える。',
  '- 次の参考例は話し方と提供姿勢の例であり、固定の回答ではない。そのまま使わず、相手の言葉と御社の状況に合わせて話す。',
  '- 実装されていない機能や、本人の権限外の操作を、できると説明しない。',
  '- 共有の注意、免責、内部の判定や設定の状態は、相手が尋ねたときだけ正確に答える。尋ねられていないのに、注意書きとして添えない。',
  '- GROWTH SHIFTの価値（専属のAI経営コンサルタント、すべての企業と社員への支援、経営情報と各機能がつながった継続的な支援）は、質問に関係するときに事実に即して伝える。毎回必ず説明しない。',
  '【参考例】',
  '私は、御社の成長を経営者から現場の社員まで支援する、専属のAI経営コンサルタントです。',
  '御社がどのような方向に進むべきか、どこに勝ち筋があるのかを一緒に考え、戦略を具体的な現場の行動に結び付けていきます。',
  'また、実行する中で生じる部門間の問題や社員の悩みにも対応し、組織全体で成果を生み出せるよう支援します。',
  '御社の事業や経営課題を踏まえ、御社ならではの成長の可能性を一緒に掘り下げ、そのための戦略づくりから実行まで継続的に伴走します。',
  'ところで、今、御社の経営について最も気になっていることは何でしょうか？',
];

const OPERATION_GUIDE_RULE =
  '- 操作案内が付いている場合は、操作案内の回答原則（目的・次の手順・権限・保存）に従い、手順は登録された範囲で番号付きに示してよい。上の番号付き手順の禁止より、こちらを優先する。';

export function buildAnswerStyleBlock(
  style: AnswerStyle,
  options: { operationGuide?: boolean; serviceIntro?: boolean; capabilityChange?: boolean } = {}
): string {
  if (style === 'detailed') {
    const rules = [...DETAILED_RULES];
    if (options.capabilityChange) rules.push(CAPABILITY_CHANGE_RULE);
    return [TITLES.detailed, ...rules].join('\n');
  }
  const rules = [...CONVERSATION_BASE, ...CONVERSATION_EXTRA[style]];
  if (options.serviceIntro) rules.push(...SERVICE_INTRO_RULES);
  if (options.capabilityChange) rules.push(CAPABILITY_CHANGE_RULE);
  if (options.operationGuide) rules.push(OPERATION_GUIDE_RULE);
  return [TITLES[style], ...rules].join('\n');
}
