/** Empty month keeps the established January estimate; any supplied value must be an integer from 1 to 12. */
export function isValidOptionalDrawMonthInput(raw: string): boolean {
  const text = raw.trim();
  if (text === '') return true;
  if (!/^\d+$/.test(text)) return false;
  const month = Number(text);
  return Number.isFinite(month) && Number.isInteger(month) && month >= 1 && month <= 12;
}

export function invalidDrawMonthNameOf(
  loans: Array<{ name: string; drawMonth: string }>,
): string | null {
  const invalid = loans.find((loan) => !isValidOptionalDrawMonthInput(loan.drawMonth));
  return invalid ? invalid.name.trim() || '新規借入' : null;
}
