/* 画面にGPT-Liveの操作を出すかの判定（表示の制御のみ）。接続の許可は /api/live/session がサーバーで判定する。
 * Next.js は process.env.NEXT_PUBLIC_* の参照を build 時に埋め込むため、参照は必ず直接書く。 */
export function gptLiveAllowedFor(
  companyId: string | null | undefined,
  enabled: string | undefined = process.env.NEXT_PUBLIC_GPT_LIVE_ENABLED,
  allowedCompanyIds: string | undefined = process.env.NEXT_PUBLIC_GPT_LIVE_COMPANY_IDS,
): boolean {
  if (enabled !== 'true' || !companyId) return false;
  const allowed = (allowedCompanyIds ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  return allowed.includes('*') || allowed.includes(companyId);
}
