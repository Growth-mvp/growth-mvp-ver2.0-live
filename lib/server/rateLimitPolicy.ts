export type RateLimitClass =
  | { kind: 'ai-generation' }
  | { kind: 'ai-api' }
  | { kind: 'management'; scope: 'invite' | 'member' };

export const RATE_LIMIT_RULES = {
  aiGenerationPerMinute: 10,
  aiGenerationPerDay: 50,
  aiApiPerMinute: 60,
  invitePerHour: 10,
  memberPerHour: 20,
  ipUnauthPerMinute: 30,
  ipAuthPerMinute: 120,
} as const;

// 費用の発生する生成系（OpenAI を直接呼ぶ）
const AI_GENERATION_PATTERNS: RegExp[] = [
  /^\/api\/generate(?:-[^/]+)?$/,
  /^\/api\/recommend-[^/]+$/,
  /^\/api\/okr-from-exec$/,
  /^\/api\/companion\/risk-review$/,
  /^\/api\/ask-ceo-agent$/,
  /^\/api\/org-alignment\/(?:admin\/insights\/generate|admin\/topic-publications|generate|intake)$/,
  /^\/api\/plans\/[^/]+\/generate$/,
  /^\/api\/stage1\/autofill\/web$/,
  /^\/api\/stage2\/(?:consult-intent|deep-dive|generate-[^/]+)$/,
  /^\/api\/stage3\/(?:adjustment\/(?:analyze|propose|regenerate|verify)|generate-strategy-bridge)$/,
  /^\/api\/stage4\/(?:generate-execution-draft|plan-documents\/generate)$/,
  /^\/api\/stage5\/(?:assist-execution|consult-draft)$/,
];

// 生成ではないが、AI の呼び出しに到達しうる API（一覧・表示・状態遷移）
const AI_API_PATTERNS: RegExp[] = [
  /^\/api\/stage4\/plan-documents(?:\/(?:list|preview|transition|use-draft))?$/,
  /^\/api\/stage4\/project-identity$/,
];

const MANAGEMENT_PATTERNS: Array<{ pattern: RegExp; scope: 'invite' | 'member' }> = [
  { pattern: /^\/api\/invites(?:\/|$)/, scope: 'invite' },
  { pattern: /^\/api\/members(?:\/|$)/, scope: 'member' },
  { pattern: /^\/api\/companies\/provision$/, scope: 'member' },
];

export function classifyApiPath(pathname: string): RateLimitClass | null {
  if (AI_GENERATION_PATTERNS.some((p) => p.test(pathname))) return { kind: 'ai-generation' };
  if (AI_API_PATTERNS.some((p) => p.test(pathname))) return { kind: 'ai-api' };
  const management = MANAGEMENT_PATTERNS.find((m) => m.pattern.test(pathname));
  if (management) return { kind: 'management', scope: management.scope };
  return null;
}
