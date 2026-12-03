/* STAGE5 の KPI 実績の登録を、相談の指示から読む（AIは呼ばない。保存もしない）。
 * 対象は、単位が「件」のKPI。案件の特定と、年の解決（今年・来年・西暦）は呼び出し側で行う。 */
import { normalizeDigits } from './stage4';

/** 年の指定：西暦（2025年）、相対（今年・来年・再来年）、指定なし（呼び出し側の今年） */
export type Stage5KrYearRef = { absolute: number } | { offset: number } | null;

export type Stage5KrIntent = { kind: 'kr-actual'; year: Stage5KrYearRef; month: number; value: number };

export const COUNT_UNIT = '件';

const KR_ACTUAL_PATTERN = /(?:((?:19|20)\d{2})年|(再来年|来年|今年)の?)?(\d{1,2})月の?KPI実績を(\d+(?:\.\d+)?)件で登録して$/;
const RELATIVE_OFFSET: Record<string, number> = { 今年: 0, 来年: 1, 再来年: 2 };

export function parseStage5KrIntent(text: string): Stage5KrIntent | null {
  const trimmed = normalizeDigits(text.trim().replace(/[。.]$/, ''));
  const m = trimmed.match(KR_ACTUAL_PATTERN);
  if (!m) return null;
  const month = Number(m[3]);
  const value = Number(m[4]);
  if (month < 1 || month > 12 || !Number.isInteger(value) || value < 0) return null;
  const year: Stage5KrYearRef = m[1] ? { absolute: Number(m[1]) } : m[2] ? { offset: RELATIVE_OFFSET[m[2]] } : null;
  return { kind: 'kr-actual', year, month, value };
}

/** 指示の年を、基準の年（今年）から決める */
export function yearOf(ref: Stage5KrYearRef, currentYear: number): number {
  if (ref === null) return currentYear;
  return 'absolute' in ref ? ref.absolute : currentYear + ref.offset;
}

type KrLike = { id?: unknown; label?: unknown; unit?: unknown };

/** 件数（単位が「件」）のKPIで、識別子のあるもの */
export function countKrsOf<T extends KrLike>(okrsV2: unknown): T[] {
  const list: T[] = Array.isArray(okrsV2) ? (okrsV2 as T[]) : [];
  return list.filter((k) => typeof k?.id === 'string' && k.id !== '' && k.unit === COUNT_UNIT);
}
