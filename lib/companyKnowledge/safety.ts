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
