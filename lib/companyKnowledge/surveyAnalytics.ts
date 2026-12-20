export type SurveyDirection = 'higher_positive' | 'higher_negative' | 'unknown';

export type SurveyNumericQuestion = {
  question: string;
  count: number;
  mean: number;
  scale: string | null;
  scaleMin: number | null;
  scaleMax: number | null;
  distribution: Record<string, number>;
  suggestedDirection: SurveyDirection;
  direction: SurveyDirection;
  directionConfirmed: boolean;
  favorablePercentage: number | null;
  unfavorablePercentage: number | null;
};

export type SurveyMetrics = {
  dataRowCount: number;
  freeTextQuestions: Array<{ question: string; validAnswers: number; withheld: boolean; themes: Array<{ theme: string; count: number; percentage: number }>; unclassifiedCount: number }>;
  numericQuestions: SurveyNumericQuestion[];
};

/** Canonical, privacy-safe rendering shared by the admin UI and AI retrieval context. */
export function formatSurveyNumericQuestion(metric: SurveyNumericQuestion): string {
  const direction = metric.directionConfirmed
    ? metric.direction === 'higher_positive' ? '高得点ほど肯定側' : metric.direction === 'higher_negative' ? '高得点ほど否定側' : '不明'
    : '未確認';
  const ratesAllowed = metric.directionConfirmed && metric.direction !== 'unknown';
  return [
    `設問: ${metric.question}`,
    `有効回答数: ${metric.count}`,
    `平均値: ${metric.mean}`,
    `尺度: ${metric.scale ?? '未確認'}（${metric.scaleMin ?? '未確認'}〜${metric.scaleMax ?? '未確認'}）`,
    `尺度方向: ${direction}`,
    `肯定率: ${ratesAllowed && metric.favorablePercentage != null ? `${metric.favorablePercentage}%` : '未算出'}`,
    `否定率: ${ratesAllowed && metric.unfavorablePercentage != null ? `${metric.unfavorablePercentage}%` : '未算出'}`,
  ].join('\n');
}

const MAX_CHUNK_CHARS = 4000;
const MAX_CHUNKS = 100;

export type SurveyAggregateChunk = { heading: string; content: string; sourceRef: string };

export function buildSurveyAggregateChunk(input: {
  surveyName: string | null;
  periodFrom: string | null;
  periodUntil: string | null;
  surveyQuestions: string[];
  targetPopulation: string | null;
  populationCount: number | null;
  responseCount: number | null;
  usageScope: string | null;
  sourceLabel?: string | null;
  metrics?: SurveyMetrics;
  generalizedTopics?: string;
}): SurveyAggregateChunk[] {
  const metrics = input.metrics ?? { dataRowCount: 0, freeTextQuestions: [], numericQuestions: [] };
  const responseRate = input.populationCount != null && input.responseCount != null && input.populationCount > 0 && input.responseCount <= input.populationCount
    ? `${(input.responseCount / input.populationCount * 100).toFixed(1)}%` : '未算出';
  const common = [
    `調査名: ${input.surveyName || '未確認'}`,
    `調査時期: ${input.periodFrom || '未確認'}〜${input.periodUntil || '未確認'}`,
    `調査対象: ${input.targetPopulation || '未確認'}、対象人数: ${input.populationCount ?? '未確認'}、回答人数: ${input.responseCount ?? '未確認'}、回答率: ${responseRate}`,
    `出所: ${input.sourceLabel || '管理者が確認する調査集計'}`,
    `利用範囲: ${input.usageScope || '未確認'}`,
  ];
  const cautions = '集計上の注意: 自由記述の原文は外部AIへ送信しない。1回答が複数テーマに該当する場合があり、割合の合計は100%を超える場合がある。割合の分母は各設問の有効回答数。10件以上でも匿名性・代表性を保証しない。未確認の尺度方向は肯定率・否定率を算出しない。AI解釈は事実集計ではなく未確認仮説として区別する。';
  const units: Array<{ key: string; heading: string; question: string; content: string }> = [];
  units.push({ key: 'survey:overview', heading: 'アンケート集計（調査概要）', question: '調査概要', content: `分類: 社員アンケートのプログラム計算済み集計（事実）\nデータ行数: ${metrics.dataRowCount || '未確認'}（回答人数とは別）\n設問数: ${input.surveyQuestions.length}\n${cautions}` });
  metrics.numericQuestions.forEach((question, index) => units.push({
    key: `survey:numeric:${index}`, heading: `アンケート集計（数値設問${index + 1}）`, question: question.question,
    content: formatSurveyNumericQuestion(question),
  }));
  metrics.freeTextQuestions.forEach((question, index) => {
    const themes = question.themes.map((theme) => `${theme.theme}: ${theme.count}/${question.validAnswers}件 (${theme.percentage}%、分母=${question.validAnswers}件)`).join('\n') || '該当テーマなし';
    units.push({ key: `survey:free:${index}`, heading: `アンケート集計（自由記述設問${index + 1}）`, question: question.question,
      content: `有効回答数: ${question.validAnswers}件（分母=${question.validAnswers}件）\nテーマ別集計: ${question.withheld ? '保留（少数回答または再識別リスク）' : `\n${themes}`}\n未分類回答数: ${question.withheld ? '保留' : `${question.unclassifiedCount}件`}` });
  });
  const calculatedQuestions = new Set([...metrics.numericQuestions, ...metrics.freeTextQuestions].map((question) => question.question));
  input.surveyQuestions.filter((question) => !calculatedQuestions.has(question)).forEach((question, index) => units.push({
    key: `survey:unaggregated:${index}`, heading: 'アンケート集計（未集計設問）', question,
    content: 'この設問の回答数・割合・テーマ集計は安全な形で確認できていません。回答内容や結果を推測せず、検索時の根拠として扱わないでください。',
  }));
  if (input.generalizedTopics?.trim()) units.push({ key: 'survey:admin-topics', heading: 'アンケート集計（管理者確認済み論点）', question: '管理者確認済み組織論点', content: `管理者が確認した一般化済み論点（解釈・仮説を含み得る参考情報）:\n${input.generalizedTopics.trim()}` });
  const chunks = units.map((unit) => {
    const classification = unit.key === 'survey:admin-topics'
      ? '分類: 管理者が確認した一般化済み参考論点（プログラム集計の事実とは区別）'
      : '分類: 社員アンケートのプログラム計算済み集計（事実）';
    const content = [classification, ...common, `設問: ${unit.question}`, unit.content].join('\n');
    if (Array.from(content).length > MAX_CHUNK_CHARS) throw new Error(`アンケート集計「${unit.question}」が1チャンク4,000文字を超えています。設問文または管理者確認済み論点を短くしてください。`);
    return { heading: unit.heading, content, sourceRef: unit.key };
  });
  if (chunks.length > MAX_CHUNKS) throw new Error(`アンケート集計が詳細情報の上限${MAX_CHUNKS}件を超えています。設問数を減らすか、調査を複数の資料に分けてください。`);
  return chunks;
}

const POSITIVE_LABEL = /満足|納得|公平|公正|やりがい|働きやす|成長|連携|達成|貢献|評価され|支援|信頼|充実|意欲|良好|役立/u;
const NEGATIVE_LABEL = /負担|不満|困難|障害|問題|不安|悩み|不公平|疲労|圧力|阻害|不足|ストレス|離職|非効率/u;

export function suggestSurveyDirection(question: string): SurveyDirection {
  const positive = POSITIVE_LABEL.test(question);
  const negative = NEGATIVE_LABEL.test(question);
  return positive === negative ? 'unknown' : positive ? 'higher_positive' : 'higher_negative';
}

export function withSurveyDirection(
  question: Omit<SurveyNumericQuestion, 'direction' | 'directionConfirmed' | 'favorablePercentage' | 'unfavorablePercentage'> & Partial<Pick<SurveyNumericQuestion, 'direction' | 'directionConfirmed' | 'favorablePercentage' | 'unfavorablePercentage'>>,
  direction: SurveyDirection,
  directionConfirmed: boolean,
): SurveyNumericQuestion {
  const min = question.scaleMin;
  const max = question.scaleMax;
  const counts = Object.entries(question.distribution).filter(([score, count]) => Number.isFinite(Number(score)) && Number.isFinite(count) && count >= 0);
  if (!directionConfirmed || direction === 'unknown' || min == null || max == null || max <= min || counts.length === 0) {
    return { ...question, direction, directionConfirmed, favorablePercentage: null, unfavorablePercentage: null };
  }
  const midpoint = (min + max) / 2;
  let favorableCount = 0;
  let unfavorableCount = 0;
  let denominator = 0;
  for (const [scoreText, count] of counts) {
    const score = Number(scoreText);
    if (score < min || score > max) continue;
    denominator += count;
    const positiveScore = direction === 'higher_positive' ? score > midpoint : score < midpoint;
    const negativeScore = direction === 'higher_positive' ? score < midpoint : score > midpoint;
    if (positiveScore) favorableCount += count;
    if (negativeScore) unfavorableCount += count;
  }
  if (denominator !== question.count || denominator === 0) {
    return { ...question, direction, directionConfirmed, favorablePercentage: null, unfavorablePercentage: null };
  }
  return {
    ...question,
    direction,
    directionConfirmed,
    favorablePercentage: Number((favorableCount / denominator * 100).toFixed(1)),
    unfavorablePercentage: Number((unfavorableCount / denominator * 100).toFixed(1)),
  };
}
