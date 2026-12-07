export type Answers2AuthorityResolution = {
  answers: unknown[];
  status: 'main' | 'legacy_fallback' | 'ambiguous_empty_main_with_legacy';
  requiresMigrationReview: boolean;
};

/**
 * Resolve display data without silently treating an empty main array as proof that
 * a nonempty legacy copy was intentionally deleted. The ambiguous case uses legacy
 * answers for display but must not be saved until reviewed; the DB trigger is the
 * authoritative guard against older clients that do not carry this status.
 */
export function resolveAnswers2Authority(main: unknown, legacy: unknown): Answers2AuthorityResolution {
  const legacyAnswers = Array.isArray(legacy) ? legacy : [];
  if (Array.isArray(main)) {
    if (main.length === 0 && legacyAnswers.length > 0) {
      return {
        answers: legacyAnswers,
        status: 'ambiguous_empty_main_with_legacy',
        requiresMigrationReview: true,
      };
    }
    return { answers: main, status: 'main', requiresMigrationReview: false };
  }
  return { answers: legacyAnswers, status: 'legacy_fallback', requiresMigrationReview: false };
}

/** Compatibility helper for callers that only need the displayed answer array. */
export function chooseAuthoritativeAnswers2(main: unknown, legacy: unknown): unknown[] {
  return resolveAnswers2Authority(main, legacy).answers;
}
