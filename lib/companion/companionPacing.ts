/* 能動的な働きかけの頻度制御（進行・節目の助言・経営点検を合算する）。
 * 通常の働きかけは1日1件まで。状況が前回から実際に変わった時だけ、重大でない働きかけを合計3件まで出せる。
 * 重大リスクは、事実が新たに変わった時だけ出す（件数に数えない）。同じ内容は、状況が変わるまで繰り返さない。 */
import { jstDayKey } from './jst';
import type { CompanionStores, KeyValueStorage } from './companionPolicy';

const PREFIX = 'growth.ceoCompanion.pacing.v1';
const MAX_SHOWN = 50;
export const ORDINARY_DAILY_LIMIT = 1;
export const TOTAL_DAILY_LIMIT = 3;
export const DISMISS_COOLDOWN_MS = 10 * 60 * 1000;

export type ProactiveKind = 'progress' | 'advice' | 'risk';

export type PacingState = {
  day: string;
  /** 今日表示した重大でない働きかけの件数 */
  count: number;
  /** 表示した内容の識別子（新しい順）。閉じた・表示した内容は、状況が変わるまで出さない */
  shown: string[];
  /** 最後に表示した進行の段階（初回は null） */
  progressStep: string | null;
  /** 最後に表示した点検の事実の指紋 */
  riskFacts: string | null;
  /** 最後に利用者が閉じた時刻（ミリ秒）。直後は、重大でない働きかけを出さない */
  dismissedAt: number;
};

export type Candidate = {
  key: string;
  kind: ProactiveKind;
  /** 進行の段階（progress）、点検の事実の指紋（risk）。節目の助言は null */
  state: string | null;
  serious?: boolean;
};

const EMPTY: PacingState = { day: '', count: 0, shown: [], progressStep: null, riskFacts: null, dismissedAt: 0 };

const scopedKey = (userId: string, companyId: string) => `${PREFIX}:${userId}:${companyId}`;

function readRaw(storage: KeyValueStorage, key: string): PacingState {
  try {
    const raw = storage.getItem(key);
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Partial<PacingState>;
    return {
      day: typeof v.day === 'string' ? v.day : '',
      count: typeof v.count === 'number' ? v.count : 0,
      shown: Array.isArray(v.shown) ? v.shown.filter((s): s is string => typeof s === 'string') : [],
      progressStep: typeof v.progressStep === 'string' ? v.progressStep : null,
      riskFacts: typeof v.riskFacts === 'string' ? v.riskFacts : null,
      dismissedAt: typeof v.dismissedAt === 'number' ? v.dismissedAt : 0,
    };
  } catch {
    return EMPTY;
  }
}

export function readPacing(stores: CompanionStores, userId: string, companyId: string): PacingState {
  return readRaw(stores.local, scopedKey(userId, companyId));
}

const isSeriousRiskCandidate = (c: Candidate) => c.kind === 'risk' && Boolean(c.serious);

/** 前回表示した段階・事実から実際に変わった時だけ、例外として扱う（初回は通常扱い） */
export function isExceptionalChange(state: PacingState, c: Candidate): boolean {
  if (c.kind === 'progress') return state.progressStep !== null && c.state !== state.progressStep;
  if (c.kind === 'advice') return true;
  return false;
}

export function mayShow(state: PacingState, c: Candidate, now: number): boolean {
  if (state.shown.includes(c.key)) return false;
  if (isSeriousRiskCandidate(c)) return c.state !== state.riskFacts;
  const count = state.day === jstDayKey(now) ? state.count : 0;
  if (count >= TOTAL_DAILY_LIMIT) return false;
  if (isExceptionalChange(state, c)) return true;
  if (state.dismissedAt > 0 && now - state.dismissedAt < DISMISS_COOLDOWN_MS) return false;
  return count < ORDINARY_DAILY_LIMIT;
}

export function recordShown(stores: CompanionStores, userId: string, companyId: string, c: Candidate, now: number): void {
  try {
    const storageKey = scopedKey(userId, companyId);
    const s = readRaw(stores.local, storageKey);
    const today = jstDayKey(now);
    const base = s.day === today ? s.count : 0;
    const next: PacingState = {
      ...s,
      day: today,
      count: isSeriousRiskCandidate(c) ? base : base + 1,
      shown: [c.key, ...s.shown.filter((k) => k !== c.key)].slice(0, MAX_SHOWN),
      progressStep: c.kind === 'progress' ? c.state : s.progressStep,
      riskFacts: c.kind === 'risk' ? c.state : s.riskFacts,
    };
    stores.local.setItem(storageKey, JSON.stringify(next));
  } catch {
    /* 記録できない環境では、表示の回数を抑えられないため、表示側で一度だけに留める */
  }
}

export function recordDismissed(stores: CompanionStores, userId: string, companyId: string, now: number): void {
  try {
    const storageKey = scopedKey(userId, companyId);
    const s = readRaw(stores.local, storageKey);
    stores.local.setItem(storageKey, JSON.stringify({ ...s, dismissedAt: now }));
  } catch {
    /* 記録できない環境では、閉じた直後の抑制が効かないだけで、表示の内容は変わらない */
  }
}

/** 点検の事実の指紋（同じ事実なら同じ値になる） */
export function factsFingerprint(facts: string[]): string {
  let h = 5381;
  for (const ch of facts.join('\n')) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}
