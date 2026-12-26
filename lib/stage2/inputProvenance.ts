// AutoPilot stores these labels with its proposals; existing saved answers use the same labels.
const aiProposalPrefix = /^\s*【(?:仮回答|AutoPilot仮案)】/u;

export function isStage2AiProposal(value: unknown): boolean {
  return typeof value === 'string' && aiProposalPrefix.test(value);
}

export function splitStage2Answers(value: unknown) {
  const human: Record<string, unknown>[] = [];
  const ai: Record<string, unknown>[] = [];
  if (Array.isArray(value)) {
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const answer = [row.answer, row.value, row.body, row.text, row.response, row.reason]
        .find((entry) => typeof entry === 'string' && entry.trim());
      (isStage2AiProposal(answer) ? ai : human).push(row);
    }
  }
  return { human, ai };
}

/** Recalculate shares from registered finance, rather than reusing numbers in older AI drafts. */
export function omitDraftRevenueShare(text: string): string {
  return text.replace(/(?:売上高?構成比|売上比)(?:は|が|[：:]|\s)*(?:約)?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％]/gu, '売上構成比は同年度の登録決算で確認');
}
