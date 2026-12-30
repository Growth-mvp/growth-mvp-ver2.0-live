// AutoPilot stores these labels with its proposals; existing saved answers use the same labels.
const aiProposalPrefix = /^\s*【(?:仮回答|AutoPilot仮案|AI提案|検討仮説|要約)】/u;
export const DEEP_DIVE_BLOCK_HEADER = '【AI深掘りで追加した考え】';
const answerFields = ['answer', 'value', 'body', 'text', 'response', 'reason'] as const;

export function isStage2AiProposal(value: unknown): boolean {
  return typeof value === 'string' && aiProposalPrefix.test(value);
}

export function splitDeepDiveAddition(text: string): { human: string; addition: string } {
  const index = text.indexOf(DEEP_DIVE_BLOCK_HEADER);
  if (index < 0) return { human: text, addition: '' };
  const human = text.slice(0, index).trimEnd();
  const addition = text
    .slice(index + DEEP_DIVE_BLOCK_HEADER.length)
    .split(DEEP_DIVE_BLOCK_HEADER)
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n');
  return { human, addition };
}

export function splitStage2Answers(value: unknown) {
  const human: Record<string, unknown>[] = [];
  const ai: Record<string, unknown>[] = [];
  if (Array.isArray(value)) {
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const field = answerFields.find((key) => typeof row[key] === 'string' && (row[key] as string).trim());
      const answer = field ? (row[field] as string) : undefined;
      if (isStage2AiProposal(answer)) {
        ai.push(row);
        continue;
      }
      if (field && answer?.includes(DEEP_DIVE_BLOCK_HEADER)) {
        const { human: humanText, addition } = splitDeepDiveAddition(answer);
        if (humanText) human.push({ ...row, [field]: humanText });
        if (addition) ai.push({ ...row, [field]: addition });
        continue;
      }
      human.push(row);
    }
  }
  return { human, ai };
}

/** Recalculate shares from registered finance, rather than reusing numbers in older AI drafts. */
export function omitDraftRevenueShare(text: string): string {
  return text.replace(/(?:売上高?構成比|売上比)(?:は|が|[：:]|\s)*(?:約)?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％]/gu, '売上構成比は同年度の登録決算で確認');
}
