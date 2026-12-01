import { findScreenById } from '@/lib/screens/screenRegistry';

export const FEATURE_GUIDANCE_MARK = '【活用できる機能（相談への提案用）】';

const FEATURES: ReadonlyArray<{ screenId: string; purpose: string; when: string }> = [
  { screenId: 'stage1', purpose: '御社の数字や経営課題を整理する', when: '利益が出ない理由が分からない、強みや課題を整理したい' },
  { screenId: 'stage2', purpose: '会社がどこを目指すかを決める', when: '会社の進む方向が分からない、新しい事業を考えたい' },
  { screenId: 'stage3', purpose: '部門ごとの役割と目標を決める', when: '自分の部門が何をすべきか分からない、部門の役割が曖昧' },
  { screenId: 'stage4', purpose: '戦略を現場の仕事と実行計画に落とす', when: '戦略を具体的な仕事にできない、実行計画や目標を見直したい' },
  { screenId: 'stage5', purpose: '計画どおりに進んでいるかを確かめ、困りごとを見つける', when: '計画どおりに仕事が進まない、仕事を進めるうえで困っている' },
  { screenId: 'stage6', purpose: 'この戦略で利益や資金が足りるかを試算する', when: 'この戦略で利益が増えるか、投資で資金が足りなくならないかを知りたい' },
  {
    screenId: 'org-personal',
    purpose: '違和感や考えのずれを、自分の言葉で整理する場',
    when: '成果が評価に反映されない、上司と考えが合わない、他部門と協力しにくい、会社に本音を言いにくい',
  },
];

const INTRO =
  '御社の専属コンサルタントとして、相談の解決に役立つときだけ、次の機能を自然な言葉で提案できます。機能を使わせること自体を目的にしないでください。';

const RULES = [
  '- 原因や背景がまだ見えないときは、まず話を聞き、問題が分かってから一つだけ提案する。提案は回答の最後に添え、回答を省略しない。',
  '- 提案するときは、その機能で何ができ、相手の今の悩みにどうつながるかを一言で伝える。機能名だけで終えない。',
  '- 同じ機能を繰り返し勧めない。相手が断ったら、その後は話題にしない。挨拶や一般的な知識の質問では提案しない。',
  '- 組織変革ルームで気持ちや考えを整理することと、会社や上司に共有することは別です。共有を勧めたり、相談内容を会社へ伝えると言ったりしない。共有するかどうかは本人が決める。',
  '- 匿名での共有について聞かれたら、匿名で共有しても会社の管理者の画面には依頼者の情報が表示されることがあり、匿名が確実に守られるとは言えないと正直に伝える。',
  '- 上の一覧にない画面・機能・権限は案内しない。',
];

export function buildFeatureGuidanceBlock(): string {
  const lines = FEATURES.flatMap(({ screenId, purpose, when }) => {
    const screen = findScreenById(screenId);
    return screen ? [`- ${screen.label}：${purpose}。向いている相談：${when}`] : [];
  });
  return [FEATURE_GUIDANCE_MARK, INTRO, ...lines, ...RULES].join('\n');
}
