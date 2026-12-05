/* STAGE5 の KPI 実績の登録を、相談の指示から読む（AIは呼ばない。保存もしない）。
 * 案件・KPI・単位の特定と、年の解決（今年・来年・西暦）は呼び出し側で行う。 */
import { normalizeDigits } from './stage4';

/** 年の指定：西暦（2025年）、相対（今年・来年・再来年）、指定なし（呼び出し側の今年） */
export type Stage5KrYearRef = { absolute: number } | { offset: number } | null;

export type Stage5KrIntent = { kind: 'kr-actual'; year: Stage5KrYearRef; month: number; value: number; unit: string; krLabel?: string };

const KR_ACTUAL_PATTERN = /(?:「([^」]{1,80})」の?)?(?:((?:19|20)\d{2})年|(再来年|来年|今年)の?)?(\d{1,2})月の?KPI実績を(\d+(?:\.\d{1,4})?)\s*(百万円|千万円|億円|万円|千円|ポイント|時間|件|社|人|名|回|％|%|pt|日|円|台|枚|個|本|点|kg|km|m|t)で登録して$/;
const RELATIVE_OFFSET: Record<string, number> = { 今年: 0, 来年: 1, 再来年: 2 };

export function parseStage5KrIntent(text: string): Stage5KrIntent | null {
  const trimmed = normalizeDigits(text.trim().replace(/[。.]$/, ''));
  const m = trimmed.match(KR_ACTUAL_PATTERN);
  if (!m) return null;
  const month = Number(m[4]);
  const value = Number(m[5]);
  if (month < 1 || month > 12 || !Number.isFinite(value) || value < 0) return null;
  const year: Stage5KrYearRef = m[2] ? { absolute: Number(m[2]) } : m[3] ? { offset: RELATIVE_OFFSET[m[3]] } : null;
  const unit = m[6] === '％' ? '%' : m[6];
  return { kind: 'kr-actual', year, month, value, unit, ...(m[1] ? { krLabel: m[1].trim() } : {}) };
}

/** 指示の年を、基準の年（今年）から決める */
export function yearOf(ref: Stage5KrYearRef, currentYear: number): number {
  if (ref === null) return currentYear;
  return 'absolute' in ref ? ref.absolute : currentYear + ref.offset;
}

type KrLike = { id?: unknown; label?: unknown; unit?: unknown };

/** 数値単位と識別子があるKPI。文字列だけの単位や識別子のない旧データは除外する */
export function numericKrsOf<T extends KrLike>(okrsV2: unknown): T[] {
  const list: T[] = Array.isArray(okrsV2) ? (okrsV2 as T[]) : [];
  return list.filter((k) => typeof k?.id === 'string' && k.id !== '' && typeof k.unit === 'string' && k.unit.trim() !== '');
}

/** 入力で指定された単位と名称に一致する候補だけを返す */
export function matchingKrsOf<T extends KrLike>(okrsV2: unknown, unit: string, label?: string): T[] {
  const normalizedUnit = unit.replace('％', '%').trim();
  return numericKrsOf<T>(okrsV2).filter((k) => {
    const sameUnit = String(k.unit).replace('％', '%').trim() === normalizedUnit;
    const sameLabel = label === undefined || String(k.label ?? '').trim() === label;
    return sameUnit && sameLabel;
  });
}
