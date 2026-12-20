/** Conservative screening for chunks eligible for automatic RAG use. */
const DIRECT_IDENTIFIER = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?81[-( ]?)?0\d{1,4}[-) ]?\d{1,4}[- ]?\d{3,4}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,6}(?:さん|氏|様)/iu;
  const SENSITIVE_FACT = /(?:個人別査定|個人の査定|社員別評価|個人別給与|個人別賞与|病歴|診断名|家庭事情|社員番号|個人連絡先|給与|賃金|賞与|年収|月給|時給)/u;
const RAW_SURVEY = /(?:回答|自由記述|コメント|社員の声|回答例)\s*[0-9０-９A-Za-z一二三四五六七八九十]*\s*[：:]\s*\S.{8,}|[「“"][^」”"]{20,}[」”"]/u;
const REIDENTIFICATION_RISK = /(?:唯一の|一人だけ|ひとりだけ|わずか\s*\d+\s*人|\d+人だけ|特定の部署|特定のチーム|プロジェクト名|案件名)/u;

export type ChunkSafety = 'safe' | 'held';
export function classifyChunkSafety(input: { heading: string; content: string; survey: boolean }): ChunkSafety {
  const text = `${input.heading}\n${input.content}`;
  if (DIRECT_IDENTIFIER.test(text) || SENSITIVE_FACT.test(text) || REIDENTIFICATION_RISK.test(text)) return 'held';
  if (input.survey && RAW_SURVEY.test(text)) return 'held';
  return 'safe';
}

export function screenKnowledgeText(value: string, survey: boolean) {
  const safeLines: string[] = [];
  let heldCount = 0;
  for (const line of value.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    if (classifyChunkSafety({ heading: '', content: line, survey }) === 'held') heldCount += 1;
    else safeLines.push(line);
  }
  return { safeText: safeLines.join('\n'), heldCount };
}

function screenSurveyMetrics(metrics: CompanyKnowledgeSurveyMetrics | null | undefined, survey: boolean) {
  if (!metrics) return { metrics, heldCount: 0 };
  let heldCount = 0;
  const numericQuestions = metrics.metrics.numericQuestions.flatMap((question) => {
    const title = screenKnowledgeText(question.question, survey);
    heldCount += title.heldCount;
    return title.safeText ? [{ ...question, question: title.safeText }] : [];
  });
  const freeTextQuestions = metrics.metrics.freeTextQuestions.flatMap((question) => {
    const title = screenKnowledgeText(question.question, survey);
    heldCount += title.heldCount;
    const themes = question.themes.flatMap((theme) => {
      const safe = screenKnowledgeText(theme.theme, survey);
      heldCount += safe.heldCount;
      return safe.safeText ? [{ ...theme, theme: safe.safeText }] : [];
    });
    return title.safeText ? [{ ...question, question: title.safeText, themes }] : [];
  });
  const generalized = screenKnowledgeText(metrics.generalizedTopics, survey);
  heldCount += generalized.heldCount;
  return {
    metrics: { ...metrics, generalizedTopics: generalized.safeText, metrics: { ...metrics.metrics, numericQuestions, freeTextQuestions } },
    heldCount,
  };
}

export type CompanyKnowledgeSurveyMetrics = {
  generalizedTopics: string;
  metrics: {
    numericQuestions: Array<{ question: string; [key: string]: unknown }>;
    freeTextQuestions: Array<{ question: string; themes: Array<{ theme: string; [key: string]: unknown }>; [key: string]: unknown }>;
  };
  excludedChunkKeys: string[];
};

export function screenKnowledgeDraft(input: {
  title?: string;
  sourceLabel?: string;
  summary: string;
  surveyName?: string | null;
  surveyQuestions?: string[] | null;
  targetPopulation?: string | null;
  usageScope?: string | null;
  knowledgeChunks?: Array<{ heading: string; content: string; sourceRef?: string }>;
  surveyMetrics?: CompanyKnowledgeSurveyMetrics | null;
}, survey: boolean) {
  const title = input.title == null ? undefined : screenKnowledgeText(input.title, survey);
  const sourceLabel = input.sourceLabel == null ? undefined : screenKnowledgeText(input.sourceLabel, survey);
  const summary = screenKnowledgeText(input.summary, survey);
  const chunks = screenKnowledgeChunks(input.knowledgeChunks ?? [], survey);
  const metrics = screenSurveyMetrics(input.surveyMetrics, survey);
  const surveyName = input.surveyName == null ? { safeText: input.surveyName, heldCount: 0 } : screenKnowledgeText(input.surveyName, survey);
  const targetPopulation = input.targetPopulation == null ? { safeText: input.targetPopulation, heldCount: 0 } : screenKnowledgeText(input.targetPopulation, survey);
  const usageScope = input.usageScope == null ? { safeText: input.usageScope, heldCount: 0 } : screenKnowledgeText(input.usageScope, survey);
  const surveyQuestions = (input.surveyQuestions ?? []).flatMap((question) => {
    const result = screenKnowledgeText(question, survey);
    return result.safeText ? [result.safeText] : [];
  });
  const questionHeldCount = (input.surveyQuestions ?? []).length - surveyQuestions.length;
  return {
    title: title?.safeText,
    sourceLabel: sourceLabel?.safeText,
    summary: summary.safeText,
    chunks,
    surveyName: surveyName.safeText,
    surveyQuestions: input.surveyQuestions == null ? input.surveyQuestions : surveyQuestions,
    targetPopulation: targetPopulation.safeText,
    usageScope: usageScope.safeText,
    surveyMetrics: metrics.metrics,
    heldCount: (title?.heldCount ?? 0) + (sourceLabel?.heldCount ?? 0) + summary.heldCount + chunks.heldCount + metrics.heldCount + surveyName.heldCount + targetPopulation.heldCount + usageScope.heldCount + questionHeldCount,
  };
}

export function screenKnowledgeChunks(chunks: Array<{ heading: string; content: string; sourceRef?: string }>, survey: boolean) {
  const safe: Array<{ heading: string; content: string; sourceRef: string; autoSafetyStatus: 'safe' }> = [];
  let heldCount = 0;
  for (const chunk of chunks) {
    if (!chunk.sourceRef?.trim() || classifyChunkSafety({ heading: chunk.heading, content: chunk.content, survey }) === 'held') {
      heldCount += 1;
      continue;
    }
    safe.push({ heading: chunk.heading, content: chunk.content, sourceRef: chunk.sourceRef ?? '', autoSafetyStatus: 'safe' });
  }
  return { safe, heldCount };
}
