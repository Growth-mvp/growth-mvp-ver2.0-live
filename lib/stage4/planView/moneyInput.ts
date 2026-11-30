/* 財務・投資の金額入力の単位変換（万円 ⇄ 円）。入力欄はすべてこれを使い、保存は円の整数にする。
 * 空欄は未入力（undefined）のままにし、0円とはみなさない。 */

const MAN_YEN = 10_000;
const MAN_PATTERN = /^\d+(\.\d*)?$|^\.\d+$/;

/** 万円の入力文字列を円にする。空欄・数字でない値は undefined。1円未満は四捨五入する。 */
export function manInputToYen(text: string): number | undefined {
  const t = text.replace(/[,，\s]/g, '');
  if (t === '' || !MAN_PATTERN.test(t)) return undefined;
  const man = Number(t);
  return Number.isFinite(man) ? Math.round(man * MAN_YEN) : undefined;
}

/** 円の値を、入力欄に出す万円の文字列にする（小数第4位まで＝1円単位まで正確）。未入力は空欄 */
export function yenToManInput(yen: number | undefined): string {
  if (yen === undefined || !Number.isFinite(yen)) return '';
  return String(Number((yen / MAN_YEN).toFixed(4)));
}

/** 表示用：円を「1,234.5万円」にする */
export function formatManYen(yen: number): string {
  return `${(yen / MAN_YEN).toLocaleString('ja-JP', { maximumFractionDigits: 4 })}万円`;
}

/** 表示用：円を「1,234,500円」にする（万円入力の確認に使う） */
export function formatYenWithCommas(yen: number): string {
  return `${Math.round(yen).toLocaleString('ja-JP')}円`;
}
