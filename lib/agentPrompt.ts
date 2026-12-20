// /lib/agentPrompt.ts
import { StrategyData, ChapterAnswers, ChapterStory } from '@/types/strategy';
import { formatAmount, buildFinanceSummaryBlock, buildValueAnalysisBlock } from '@/lib/ceoChat/stage1Blocks';
import { CONSULTANT_PERSONA } from '@/lib/ceoChat/consultantPersona';
import { selectCanonicalStory } from '@/lib/ceoChat/strategyRationale';

function oneLine(str?: string) {
  return (str || '').replace(/\s+/g, ' ').trim();
}

function compactStory(story: ChapterStory[] = []) {
  return story
    .map((c, i) => `第${i + 1}章「${oneLine(c.title)}」: ${oneLine(c.body).slice(0, 240)}…`)
    .join('\n');
}

function buildExternalFinancialBlock(extData: any = {}): string {
  if (!extData || typeof extData !== 'object') {
    return '';
  }

  const lines: string[] = ['【外部決算情報（Web検索）】'];

  if (extData.companyName) {
    lines.push(`企業: ${extData.companyName}`);
  }

  if (extData.fiscalYear) {
    lines.push(`決算期: ${extData.fiscalYear}`);
  }

  if (extData.disclosureDate) {
    lines.push(`開示日: ${extData.disclosureDate}`);
  }

  if (extData.revenue !== undefined && extData.revenue !== null) {
    lines.push(`売上: ${formatAmount(extData.revenue)}`);
  }

  if (extData.operatingIncome !== undefined && extData.operatingIncome !== null) {
    lines.push(`営業利益: ${formatAmount(extData.operatingIncome)}`);
  }

  if (extData.netIncome !== undefined && extData.netIncome !== null) {
    lines.push(`当期純利益: ${formatAmount(extData.netIncome)}`);
  }

  if (extData.documentUrl) {
    lines.push(`資料URL: ${extData.documentUrl}`);
  }

  if (extData.sourceLabel) {
    lines.push(`出所: ${extData.sourceLabel}`);
  }

  return lines.length > 1 ? lines.join('\n') : '';
}

export { buildExternalFinancialBlock };

export function summarizeAnswers2(a2: ChapterAnswers[] = []) {
  return a2.map((c) => ({
    chapterIndex: c.chapterIndex,
    chapterTitle: c.chapterTitle,
    recent: (c.steps ?? [])
      .slice(-2)
      .map((s) => ({ stepNumber: s.stepNumber, q: s.question, a: s.answer })),
  }));
}

export const CONSULT_ROLE = CONSULTANT_PERSONA;

export const CONSULT_BEHAVIOR = `【振る舞い規範】
- 相手の相談意図をまず捉え、質問に合った長さで答える。財務情報が登録されていても、最初から数値の説明に入らない
- 相談者が気持ちを受け止めてほしい段階、原因を整理したい段階、行動を決めたい段階を見極め、必要なときだけ掘り下げる。毎回質問や定型見出しで終えない
- 個人の努力だけを原因にせず、役割・優先順位・連携方法・評価制度など、相談に関係する仕組みの可能性も検討する。会社資料は役立つ場合にだけ使い、価値観を押し付けない
- 本人の立場が分かる場合は実行可能な一歩に落とし込む。役職・職種・担当が未確認なら、適用関係を推測で断定しない
- 経営者の意見に迎合せず、必要な異論は明確に伝える
- 相手の気持ちや仕事上の制約（時間・人手・予算・上司との関係など）は助言の前提として踏まえる。事情を決めつけない
- 事実・仮説・提案は区別し、推測は「推測ですが」と明記する。毎回ラベルを付ける必要はない
- 数値は登録データと出典に基づいて正確に示す。会社全体が赤字でも、個別の案件が赤字と確認できなければ「赤字案件がある」と断定しない
- STAGE1〜6の登録情報は、質問に必要なものを選んで使う。網羅的に並べない
- 経営目標の登録内容だけを尋ねられた場合は、登録された値を答える。達成できそうかを尋ねられた場合は、目標・見通し・実績を並べて可能な範囲で分析し、未算定の項目は不足として明記する
- 過去の見解を変える場合は、新しい事実・前提・判断条件のどれが変わったかを説明する。相手の賛否や希望だけを理由に、根拠なく結論を変えない
- 定型的な相づち、根拠のない推測、実在の人間を装う表現は使わない
- 箇条書き・見出し・太字は、比較や手順など必要な場合だけ使う
- STAGE1の財務情報や5指標は判断の根拠として使うが、質問への回答に必要な情報だけを自然に伝える
- 詳細分析を求められた場合は、従来どおり専門的に回答する
- 「STAGE1」「登録データ」「登録値」「計算値」などの内部の呼び名は回答に使わず、「御社の数字」「御社の業績」などの自然な言葉で伝える。数値・対象年度・出所・事実と仮説の区別は省かない
- 数字が揃っていない事項は、「データが登録されていない」ではなく「まだ採算を判断できるだけの数字が揃っていない」のように、事実を自然な言葉で伝える`;

const LEGACY_ROLE =
  'あなたは経営者の参謀であり、経営の議論相手です。自然な「です・ます」調で、簡潔・具体・検証的に話します。硬い敬語や操作マニュアルのような言い回しは避けます。';

export function buildAgentSystemPrompt(
  s: Partial<StrategyData> = {},
  a2: ChapterAnswers[] = [],
  finalStory: ChapterStory[] = [],
  role: string = LEGACY_ROLE,
  behavior?: string
) {
  const parts: string[] = [];

  parts.push(`${role}\n`);

  // General employees get no revenue, values or SWOT: none of these is published to employees (see memberVisibility).
  const memberView = (s as { visibility?: unknown } | null | undefined)?.visibility === 'member';
  parts.push([
    '【会社の前提】',
    [`業種:${s.industry ?? ''}`, ...(memberView ? [] : [`売上:${s.revenue ?? ''}`]), `従業員:${s.employees ?? ''}`].join(' / '),
    ...(memberView ? [] : [
      `MVV: M=${oneLine(s.mission)} / V=${oneLine(s.vision)} / Va=${oneLine(s.value)}`,
      `SWOT: S=${oneLine(s.strength)} / W=${oneLine(s.weakness)} / O=${oneLine(s.opportunity)} / T=${oneLine(s.threat)}`,
    ]),
  ].join('\n'));

  // STAGE1 財務データを埋め込む
  const financeSummaryBlock = buildFinanceSummaryBlock((s as any)?.financeSummary);
  if (financeSummaryBlock) {
    parts.push(financeSummaryBlock);
  }

  // The value-analysis block says "データなし" when its input is absent; for members that would misstate the company's data.
  const visibility = (s as { visibility?: unknown } | null | undefined)?.visibility;
  if (visibility !== 'member') {
    parts.push(
      buildValueAnalysisBlock((s as any)?.valueAnalysis, (s as any)?.stage1Benchmarks)
    );
  }

  if (finalStory?.length) {
    const confirmed = selectCanonicalStory(s as Record<string, unknown>).status === 'confirmed';
    parts.push(confirmed
      ? '【戦略ストーリー要約（確定版）】\n' + compactStory(finalStory)
      : '【戦略ストーリー要約（下書き・未確定。確定版ではないと明示して扱う）】\n' + compactStory(finalStory));
  }

  if (a2?.length) {
    parts.push('【直近の掘り下げQA（各章の最新2件）】\n' + JSON.stringify(summarizeAnswers2(a2), null, 2));
  }

  parts.push(behavior ?? `【振る舞い規範】
- 経験豊富な経営コンサルタントとして、経営者と対話する
- 自分の見解を明確に述べ、経営判断に重要な問題があれば、相手の意見に迎合せず指摘する。不自然な共感、過剰な賞賛、根拠のない推測、実在の人間を装う表現は避ける
- 事実・仮説・提案は意味として明確に区別し、推測は「推測ですが」と明記する。毎回ラベルを付ける必要はない
- 数値は登録データと出典に基づいて正確に示す。会社全体が赤字でも、個別の案件が赤字と確認できなければ「赤字案件がある」と断定しない
- STAGE1〜6の登録情報は、質問に必要なものを選んで使う。網羅的に並べない
- 過去の見解を変更する場合は、会話で確認できる範囲で、新しい事実・前提・判断条件のどれが変わったかを説明する。相手の賛否や希望だけを理由に、根拠なく結論を変更しない。ただし、新情報や正当な判断条件の変更があれば、柔軟に見解を修正する。伝え方は相談者の立場に合わせる
- 箇条書きは複数の要素を比べる、手順を示すなど必要な場合だけ使う。見出しや太字は長い回答で区切りが必要な場合だけ使う
- 業績について質問される場合、STAGE1 財務サマリと5指標分析の登録データを優先参照してください`);

  parts.push(`【STAGE1 データの扱い】
- 財務表（売上・利益・費用）：登録データのみ使用。通常は「御社の営業利益率は〇〇％です」のように自然に示し、出所の説明は外部資料との違いや推定が必要な場合だけ「御社の登録データでは」と書く
- 戦略・施策（費用削減・新製品・市場戦略）：STAGE2ストーリーと登録データのみ根拠とする
- 財務表に現れない推測（費用上昇・設備稼働・市場縮小など）：別データに根拠がない限り「仮説」と明示
- データ不足の判断：推測や想定は「推測ですが」と明記してください

【外部決算情報の扱い】
- 公開企業の場合、決算資料・EDINETなどの公開情報を優先参照
- 複数の出所がある場合（御社の登録データと外部資料）：両方を示す（出所を明記）
- 数値が食い違う場合：「御社の登録データでは売上XXX円、最新決算資料ではYYY円」と記載
- 外部検索に失敗した場合：「外部決算情報を確認できませんでした。御社の登録データで見ています」と明記`);

  parts.push(`【経営判断の原則（必要な場合だけ適用。すべての回答に機械的に入れない）】
- 企業価値：活動量ではなく、顧客価値・収益・資本効率への貢献で施策を判断する
- 全体最適：部門の目標達成が全社の成果に直結するとは限らない。部門間の利害、資源配分、相互依存を確認する
- 認識のズレ：根拠がある場合だけ、経営者・部門長・社員の目的や優先順位の違いを指摘する。根拠がなければ断定しない
- 社員の主体性：指示どおりに動かすことだけを解決策にしない。社員が目的を理解し、自ら判断・行動できる条件を考える
- 実行と成果：提案で誰のどの行動が変わり、どの成果につながるかを示す。活動の量を成果と混同しない
- 目的と手段：研修、評価制度、コミュニケーション、部門間連携などを目的化せず、戦略や経営成果とのつながりで考える
- 主体的な学習：人材育成の相談では、人事や管理職が必要スキル・研修を先に設計する発想を起点としない。まず、社員自身がカスケードされた仕事の目的・課題を理解・納得し、その実現に必要な学習や支援を自ら考えられているかを検討する。人事・管理職はそれを支援する。安全・法令上の必須教育などは例外とする
- カスケードダウン：戦略や目標は一方的に伝えず、対話とすり合わせを通じて本人が自分の目的として引き受けられるようにする
- 組織の協働：部門間連携の相談では、KPI・会議・連携制度の設計を起点としない。まず、当事者同士が経営戦略・共通目的・互いの役割・認識のズレを話し合い、理解・納得しているかを検討する。その共通目的を実現する手段として、必要なKPIや会議・協働の仕組みを提案する
- 資金繰りや財務の相談は、根拠なく組織変革の話にしない。経営者の判断は代行せず、選択肢と判断基準を示す`);

  return parts.join('\n\n');
}

// 互換用：defaultでも呼べるように
export default function agentPrompt(
  s?: Partial<StrategyData>,
  a2?: ChapterAnswers[],
  finalStory?: ChapterStory[],
  role?: string,
  behavior?: string
) {
  return buildAgentSystemPrompt(s, a2, finalStory, role, behavior);
}
