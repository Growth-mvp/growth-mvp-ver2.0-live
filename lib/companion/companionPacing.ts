/* 能動的な働きかけの頻度制御（進行・節目の助言・経営点検を合算する）。
 * 通常は1日合計1件まで。同じ内容は、状況が変わるまで繰り返さない。明確な状況の変化と新たな重大リスクだけは例外。 */
import { jstDayKey } from './jst';
import type { CompanionStores, KeyValueStorage } from './companionPolicy';

const PREFIX = 'growth.ceoCompanion.pacing.v1';
const MAX_SHOWN = 50;

export type ProactiveKind = 'progress' | 'advice' | 'risk';

export type PacingState = {
  day: string;
  count: number;
  /** 表示した内容の識別子（新しい順）。閉じた・表示した内容は、状況が変わるまで出さない */
  shown: string[];
  /** 最後に表示した進行の段階 */
  progressStep: string | null;
  /** 最後に表示した点検の事実の指紋 */
  riskFacts: string | null;
};

export type Candidate = {
  key: string;
  kind: ProactiveKind;
  /** 進行の段階（progress）、点検の事実の指紋（risk）。節目の助言は null */
  state: string | null;
  serious?: boolean;
};

const EMPTY: PacingState = { day: '', count: 0, shown: [], progressStep: null, riskFacts: null };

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
    };
  } catch {
    return EMPTY;
  }
}

export function readPacing(stores: CompanionStores, userId: string, companyId: string): PacingState {
  return readRaw(stores.local, scopedKey(userId, companyId));
}

/** 状況が変わった（前に表示した段階・事実と違う）、または新たな重大リスク。これだけは1日の上限を越えて出せる */
export function isExceptionalChange(state: PacingState, c: Candidate): boolean {
  if (c.kind === 'progress') return c.state !== state.progressStep;
  if (c.kind === 'risk') return Boolean(c.serious) && c.state !== state.riskFacts;
  return true;
}

export function mayShow(state: PacingState, c: Candidate, now: number): boolean {
  if (state.shown.includes(c.key)) return false;
  if (isExceptionalChange(state, c)) return true;
  return !(state.day === jstDayKey(now) && state.count >= 1);
}

export function recordShown(stores: CompanionStores, userId: string, companyId: string, c: Candidate, now: number): void {
  try {
    const storageKey = scopedKey(userId, companyId);
    const s = readRaw(stores.local, storageKey);
    const today = jstDayKey(now);
    const sameDay = s.day === today;
    const exceptional = isExceptionalChange(s, c);
    const next: PacingState = {
      day: today,
      count: exceptional ? (sameDay ? s.count : 0) : (sameDay ? s.count + 1 : 1),
      shown: [c.key, ...s.shown.filter((k) => k !== c.key)].slice(0, MAX_SHOWN),
      progressStep: c.kind === 'progress' ? c.state : s.progressStep,
      riskFacts: c.kind === 'risk' ? c.state : s.riskFacts,
    };
    stores.local.setItem(storageKey, JSON.stringify(next));
  } catch {
    /* 記録できない環境では、表示の回数を抑えられないため、表示側で一度だけに留める */
  }
}

/** 点検の事実の指紋（同じ事実なら同じ値になる） */
export function factsFingerprint(facts: string[]): string {
  let h = 5381;
  for (const ch of facts.join('\n')) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}
