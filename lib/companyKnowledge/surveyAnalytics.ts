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

export function buildSurveyAggregateChunk(input: {
  surveyName: string | null;
  periodFrom: string | null;
  periodUntil: string | null;
  surveyQuestions: string[];
  targetPopulation: string | null;
  populationCount: number | null;
  responseCount: number | null;
  usageScope: string | null;
  metrics?: SurveyMetrics;
  generalizedTopics?: string;
}) {
  const metrics = input.metrics ?? { dataRowCount: 0, freeTextQuestions: [], numericQuestions: [] };
  const responseRate = input.populationCount != null && input.responseCount != null && input.populationCount > 0 && input.responseCount <= input.populationCount
    ? `${(input.responseCount / input.populationCount * 100).toFixed(1)}%` : '未算出';
  const freeText = metrics.freeTextQuestions.map((question) => {
    const themes = question.themes.map((theme) => `${theme.theme}: ${theme.count}/${question.validAnswers}件 (${theme.percentage}%、分母=設問の有効回答数)`).join('、') || '該当テーマなし';
    return `設問: ${question.question}\n有効回答数: ${question.validAnswers}\nテーマ別集計: ${question.withheld ? '保留（少数回答または再識別リスク）' : themes}\n未分類回答数: ${question.withheld ? '保留' : question.unclassifiedCount}`;
  });
  const numeric = metrics.numericQuestions.map((question) => `設問: ${question.question}\n有効回答数: ${question.count}\n平均値: ${question.mean}（尺度 ${question.scale ?? '不明'}）\n尺度の高得点方向: ${question.directionConfirmed ? question.direction === 'higher_positive' ? '肯定側' : question.direction === 'higher_negative' ? '否定側' : '不明' : '未確認'}\n肯定率: ${question.favorablePercentage == null ? '未算出' : `${question.favorablePercentage}%`}\n否定率: ${question.unfavorablePercentage == null ? '未算出' : `${question.unfavorablePercentage}%`}`);
  return {
    heading: 'アンケート集計（プログラム計算）',
    sourceRef: '管理者が確認する調査集計',
    content: [
      '分類: 社員アンケートのプログラム計算済み集計（事実）', `調査名: ${input.surveyName || '未確認'}`,
      `調査時期: ${input.periodFrom || '未確認'}〜${input.periodUntil || '未確認'}`,
      `調査対象: ${input.targetPopulation || '未確認'}、対象人数: ${input.populationCount ?? '未確認'}、回答人数: ${input.responseCount ?? '未確認'}、回答率: ${responseRate}`,
      `利用範囲: ${input.usageScope || '未確認'}`, `設問: ${input.surveyQuestions.join(' / ') || '未確認'}`, `データ行数: ${metrics.dataRowCount || '未確認'}（回答人数とは別）`,
      '自由記述の設問別集計:', ...freeText, '数値設問別集計:', ...numeric,
      `管理者が確認した一般化済み論点: ${input.generalizedTopics?.trim() || 'なし'}`,
      '集計上の注意: 自由記述は原文を外部AIへ送らず、テーマ名は固定ルールで分類。1回答が複数テーマに該当する場合があり、テーマ割合の合計は100%を超えることがあります。割合は設問ごとの有効回答数が分母。10件以上でも匿名性・代表性を保証しない。未確認の尺度方向は肯定率・否定率を算出しない。AI解釈は事実集計ではなく未確認仮説として区別する。',
    ].join('\n'),
  };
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
