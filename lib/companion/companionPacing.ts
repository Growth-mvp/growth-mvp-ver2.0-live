/* 能動的な働きかけの頻度制御（進行・節目の助言・経営点検を合算する）。
 * 通常の働きかけは1日1件まで。状況が前回から実際に変わった時だけ、重大でない働きかけを合計3件まで出せる。
 * 重大リスクは、事実が新しく変わった時だけ出す（件数に数えない）。
 * 表示しただけの内容は当日だけ繰り返さず、翌日以降は同じ状況が残っていれば再提案できる。
 * 明示的に閉じた・受け入れた内容は、状況が変わるまで出さない。 */
import { jstDayKey } from './jst';
import type { CompanionStores, KeyValueStorage } from './companionPolicy';

const PREFIX = 'growth.ceoCompanion.pacing.v2';
const MAX_KEYS = 50;
export const ORDINARY_DAILY_LIMIT = 1;
export const TOTAL_DAILY_LIMIT = 3;
export const DISMISS_COOLDOWN_MS = 10 * 60 * 1000;

export type ProactiveKind = 'progress' | 'advice' | 'risk';

export type PacingState = {
  day: string;
  /** 今日表示した重大でない働きかけの件数 */
  count: number;
  /** 今日表示した内容。翌日には消え、同じ状況なら再提案できる */
  shownToday: string[];
  /** 明示的に閉じた・受け入れた内容。状況が変わるまで出さない */
  dismissed: string[];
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

const EMPTY: PacingState = { day: '', count: 0, shownToday: [], dismissed: [], progressStep: null, riskFacts: null, dismissedAt: 0 };

const scopedKey = (userId: string, companyId: string) => `${PREFIX}:${userId}:${companyId}`;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

function readRaw(storage: KeyValueStorage, key: string): PacingState {
  try {
    const raw = storage.getItem(key);
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Partial<PacingState>;
    return {
      day: typeof v.day === 'string' ? v.day : '',
      count: typeof v.count === 'number' ? v.count : 0,
      shownToday: strings(v.shownToday),
      dismissed: strings(v.dismissed),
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

/** 今日の記録だけを数える（日付が変わったら、表示の件数と今日の表示内容は0に戻る） */
function todayOf(state: PacingState, now: number): { count: number; shownToday: string[] } {
  return state.day === jstDayKey(now) ? { count: state.count, shownToday: state.shownToday } : { count: 0, shownToday: [] };
}

export function mayShow(state: PacingState, c: Candidate, now: number): boolean {
  if (state.dismissed.includes(c.key)) return false;
  const today = todayOf(state, now);
  if (today.shownToday.includes(c.key)) return false;
  if (isSeriousRiskCandidate(c)) return c.state !== state.riskFacts;
  if (state.dismissedAt > 0 && now - state.dismissedAt < DISMISS_COOLDOWN_MS && !isExceptionalChange(state, c)) return false;
  if (today.count >= TOTAL_DAILY_LIMIT) return false;
  if (isExceptionalChange(state, c)) return true;
  return today.count < ORDINARY_DAILY_LIMIT;
}

export function recordShown(stores: CompanionStores, userId: string, companyId: string, c: Candidate, now: number): void {
  try {
    const storageKey = scopedKey(userId, companyId);
    const s = readRaw(stores.local, storageKey);
    const today = todayOf(s, now);
    const next: PacingState = {
      ...s,
      day: jstDayKey(now),
      count: isSeriousRiskCandidate(c) ? today.count : today.count + 1,
      shownToday: [c.key, ...today.shownToday.filter((k) => k !== c.key)].slice(0, MAX_KEYS),
      progressStep: c.kind === 'progress' ? c.state : s.progressStep,
      riskFacts: c.kind === 'risk' ? c.state : s.riskFacts,
    };
    stores.local.setItem(storageKey, JSON.stringify(next));
  } catch {
    /* 記録できない環境では、表示の回数を抑えられないため、表示側で一度だけに留める */
  }
}

/** 利用者が明示的に閉じた・受け入れた内容を記録する。状況が変わるまで、同じ内容は出さない */
export function recordDismissed(stores: CompanionStores, userId: string, companyId: string, key: string, now: number): void {
  try {
    const storageKey = scopedKey(userId, companyId);
    const s = readRaw(stores.local, storageKey);
    const next: PacingState = {
      ...s,
      dismissed: [key, ...s.dismissed.filter((k) => k !== key)].slice(0, MAX_KEYS),
      dismissedAt: now,
    };
    stores.local.setItem(storageKey, JSON.stringify(next));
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
