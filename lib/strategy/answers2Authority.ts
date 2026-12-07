/** strategy_data.answers2 is authoritative when present, including an intentional empty array. */
export function chooseAuthoritativeAnswers2(main: unknown, legacy: unknown): unknown[] {
  if (Array.isArray(main)) return main;
  return Array.isArray(legacy) ? legacy : [];
}
