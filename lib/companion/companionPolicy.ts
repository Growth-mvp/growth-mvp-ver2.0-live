/* 自律伴走の表示制御のうち、設定・AI助言の依頼・経営点検の依頼の記録。
 * 案内の頻度と表示済み・閉じた記録は companionPacing が一本化して扱う。
 * 保存先は利用者の端末のみ（会話本文は保存しない）。 */

import { jstDayKey } from './jst';

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;
export type CompanionStores = { local: KeyValueStorage; session: KeyValueStorage };

export const COMPANION_MAX_ADVICE_PER_DAY = 2;

type AdviceDay = { day: string; count: number };

const PREF_PREFIX = 'growth.ceoCompanion.pref.v1';
const ADVICE_PREFIX = 'growth.ceoCompanion.advice.v1';

/** 環境変数で伴走を止められる（true のときは利用者の設定に関わらず出さない） */
export function isCompanionKilled(disabledFlag: string | undefined): boolean {
  return disabledFlag === 'true';
}

/** 全社データを使う能動支援の初期検証は管理者に限定する。役職の推定には使わない。 */
export function canLeadCompanyConsulting(role: unknown): boolean {
  return role === 'admin';
}

/** 担当の範囲に限った個人向けの積極支援を使えるか。範囲はサーバーが役割と所属から決める。 */
export function canUsePersonalCompanion(role: unknown): boolean {
  return role === 'admin' || role === 'manager' || role === 'member';
}

/** 利用者が選んだ設定（ON/OFF）を優先する。設定が無い場合だけ既定値を採用する。 */
export function readCompanionPref(storage: KeyValueStorage, userId: string, defaultOn = false): boolean {
  try {
    const saved = storage.getItem(`${PREF_PREFIX}:${userId}`);
    return saved === null ? defaultOn : saved === 'on';
  } catch {
    return false;
  }
}

export function writeCompanionPref(storage: KeyValueStorage, userId: string, on: boolean): void {
  try {
    storage.setItem(`${PREF_PREFIX}:${userId}`, on ? 'on' : 'off');
  } catch {
    /* 保存できなくても、この画面の中では動く */
  }
}

function scoped(prefix: string, userId: string, companyId: string): string {
  return `${prefix}:${userId}:${companyId}`;
}

function readJson<T>(storage: KeyValueStorage, key: string, fallback: T): T {
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** AI助言を依頼してよいか。同じ節目（同じ内容）では一度だけ、1日の上限を守る。
 * 失敗しても自動では再依頼しない（同じ節目は記録済みになる）。 */
export function canRequestAdvice(
  stores: CompanionStores,
  userId: string,
  companyId: string,
  milestoneKey: string,
  now: number,
): boolean {
  const advised = readJson<Record<string, true>>(stores.local, scoped(ADVICE_PREFIX, userId, companyId), {} as Record<string, true>);
  if (advised[milestoneKey]) return false;
  const day = readJson<AdviceDay>(stores.local, `${scoped(ADVICE_PREFIX, userId, companyId)}:day`, { day: '', count: 0 });
  if (day.day === jstDayKey(now) && day.count >= COMPANION_MAX_ADVICE_PER_DAY) return false;
  return true;
}

/** AI助言の依頼を記録する（依頼と同時に呼ぶ。結果が失敗でも節目は使用済みになる） */
export function recordAdviceRequested(
  stores: CompanionStores,
  userId: string,
  companyId: string,
  milestoneKey: string,
  now: number,
): void {
  try {
    const base = scoped(ADVICE_PREFIX, userId, companyId);
    const advised = readJson<Record<string, true>>(stores.local, base, {} as Record<string, true>);
    advised[milestoneKey] = true;
    stores.local.setItem(base, JSON.stringify(advised));
    const today = jstDayKey(now);
    const day = readJson<AdviceDay>(stores.local, `${base}:day`, { day: '', count: 0 });
    const next: AdviceDay = day.day === today ? { day: today, count: day.count + 1 } : { day: today, count: 1 };
    stores.local.setItem(`${base}:day`, JSON.stringify(next));
  } catch {
    /* 記録できない環境では、依頼の回数を抑えられないため、表示側で一度の依頼に留める */
  }
}

const RISK_PREFIX = 'growth.ceoCompanion.risk.v1';

/** 経営点検（STAGE5・6）を、この会社で今日まだ依頼していなければ依頼してよい（1日1回） */
export function canRequestRiskReview(stores: CompanionStores, userId: string, companyId: string, now: number): boolean {
  try {
    return stores.local.getItem(scoped(RISK_PREFIX, userId, companyId)) !== jstDayKey(now);
  } catch {
    return false;
  }
}

export function recordRiskReviewRequested(stores: CompanionStores, userId: string, companyId: string, now: number): void {
  try {
    stores.local.setItem(scoped(RISK_PREFIX, userId, companyId), jstDayKey(now));
  } catch {
    /* 記録できない環境では、依頼は1回の表示に留める（再読み込みで重ねない判定は表示側の保存に任せる） */
  }
}

const ADVICE_TEXT_PREFIX = 'growth.ceoCompanion.adviceText.v1';

/** 依頼済みの助言の本文を、このタブの中でだけ保持する（再読み込み後も再依頼せずに読めるように） */
export function readAdviceText(session: KeyValueStorage, userId: string, companyId: string, milestoneKey: string): string | null {
  const map = readJson<Record<string, string>>(session, scoped(ADVICE_TEXT_PREFIX, userId, companyId), {});
  return typeof map[milestoneKey] === 'string' ? map[milestoneKey] : null;
}

export function writeAdviceText(session: KeyValueStorage, userId: string, companyId: string, milestoneKey: string, text: string): void {
  try {
    const key = scoped(ADVICE_TEXT_PREFIX, userId, companyId);
    const map = readJson<Record<string, string>>(session, key, {});
    map[milestoneKey] = text.slice(0, 4000);
    session.setItem(key, JSON.stringify(map));
  } catch {
    /* 保存できない環境では、再読み込み後は助言を表示しない（再依頼もしない） */
  }
}
