type AnyRecord = Record<string, unknown>;

// Strategy material a general employee (member) must not receive: unconfirmed drafts, raw answers,
// financial detail, value analysis and stage 3 working state. These never enter the model input.
const MEMBER_HIDDEN_KEYS = [
  'answers2',
  'answers12',
  'swot',
  'companyTargets',
  'financeSummary',
  'financePL',
  'financeBS',
  'segmentPL',
  'segmentBS',
  'pbrManual',
  'valueAnalysis',
  'finalStory',
  'finalStoryEdited',
  'finalStoryDraft',
  'stage3_strategy_bridge',
  'stage3StrategyBridge',
  'stage3WorkingState',
] as const;

export const MEMBER_VISIBILITY_MARK = 'member';

/** Removes material that a member may not see; confirmed story and the company values (MVV) remain. */
export function redactStrategyForMember<T extends AnyRecord>(strategy: T): T {
  const copy: AnyRecord = { ...strategy, visibility: MEMBER_VISIBILITY_MARK };
  for (const key of MEMBER_HIDDEN_KEYS) delete copy[key];
  return copy as T;
}
