export type LogEditCommand = { logId: string; text: string };
/** Stable record IDs avoid accidentally editing a similarly named or older history entry. */
export function parseLogEdit(text: string): LogEditCommand | null {
  const m = text.trim().match(/^STAGE5の(?:履歴|(?:管理者)?フィードバック)「([0-9a-f-]{36})」の本文を「([^]*?)」に(?:変更|修正)して[。.]?$/i);
  if (!m || !m[2].trim() || m[2].length > 4000 || /__META__|\[FB\]/.test(m[2])) return null;
  return { logId: m[1], text: m[2].trim() };
}
