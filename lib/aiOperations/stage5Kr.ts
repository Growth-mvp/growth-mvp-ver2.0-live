/* STAGE5 の KPI 実績の登録を、相談の指示から読む（AIは呼ばない。保存もしない）。
 * 対象は、単位が「件」のKPI。案件・年は呼び出し側が決め、ここでは「○月」と「○件」だけを読む。 */
import { normalizeDigits } from './stage4';

export type Stage5KrIntent = { kind: 'kr-actual'; month: number; value: number };

export const COUNT_UNIT = '件';

const KR_ACTUAL_PATTERN = /(\d{1,2})月の?KPI実績を(\d+(?:\.\d+)?)件で登録して$/;

export function parseStage5KrIntent(text: string): Stage5KrIntent | null {
  const trimmed = normalizeDigits(text.trim().replace(/[。.]$/, ''));
  // 年の指定は読まない（年を無視して、月だけで登録しないため）
  if (/年/.test(trimmed)) return null;
  const m = trimmed.match(KR_ACTUAL_PATTERN);
  if (!m) return null;
  const month = Number(m[1]);
  const value = Number(m[2]);
  if (month < 1 || month > 12 || !Number.isInteger(value) || value < 0) return null;
  return { kind: 'kr-actual', month, value };
}

type KrLike = { id?: unknown; label?: unknown; unit?: unknown };

/** 件数（単位が「件」）のKPIで、識別子のあるもの */
export function countKrsOf<T extends KrLike>(okrsV2: unknown): T[] {
  const list: T[] = Array.isArray(okrsV2) ? (okrsV2 as T[]) : [];
  return list.filter((k) => typeof k?.id === 'string' && k.id !== '' && k.unit === COUNT_UNIT);
}
