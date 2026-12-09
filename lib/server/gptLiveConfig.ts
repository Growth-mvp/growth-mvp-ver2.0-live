import 'server-only';
import { readLiveLimits, type LiveLimits } from '@/lib/server/gptLiveQuota';

type Env = Record<string, string | undefined>;

function ids(value: string | undefined): string[] {
  return (value ?? '').split(',').map((id) => id.trim()).filter(Boolean);
}

/* GPT_LIVE_ENABLED=true が前提。GPT_LIVE_COMPANY_IDS は「*」で全企業、または企業IDの列挙。
 * GPT_LIVE_DISABLED_COMPANY_IDS に入った企業は、全体の設定に関わらず無効（緊急停止）。 */
export function gptLiveCompanyAllowed(companyId: string, env: Env = process.env): boolean {
  if (env.GPT_LIVE_ENABLED !== 'true' || !companyId) return false;
  if (ids(env.GPT_LIVE_DISABLED_COMPANY_IDS).includes(companyId)) return false;
  const allowed = ids(env.GPT_LIVE_COMPANY_IDS);
  return allowed.includes('*') || allowed.includes(companyId);
}

type LimitOverride = Partial<{
  maxConcurrentUser: number;
  maxConcurrentCompany: number;
  monthlyMinutesUser: number;
  monthlyMinutesCompany: number;
}>;

/* 企業ごとの上限。GPT_LIVE_COMPANY_LIMITS は {"<企業ID>": {...}} の JSON。
 * 不正な設定は null を返し、呼び出し側はその企業を拒否する（既定値へ黙って戻さない）。 */
export function liveLimitsFor(companyId: string, env: Env = process.env): LiveLimits | null {
  const base = readLiveLimits(env);
  const raw = env.GPT_LIVE_COMPANY_LIMITS;
  if (!raw?.trim()) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entry = (parsed as Record<string, unknown>)[companyId];
  if (entry === undefined) return base;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const override = entry as LimitOverride;
  const positive = (value: unknown, fallback: number): number | null => {
    if (value === undefined) return fallback;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  };
  const maxConcurrentUser = positive(override.maxConcurrentUser, base.maxConcurrentUser);
  const maxConcurrentCompany = positive(override.maxConcurrentCompany, base.maxConcurrentCompany);
  const monthlySecondsUser = positive(override.monthlyMinutesUser, base.monthlySecondsUser / 60);
  const monthlySecondsCompany = positive(override.monthlyMinutesCompany, base.monthlySecondsCompany / 60);
  if (maxConcurrentUser === null || maxConcurrentCompany === null || monthlySecondsUser === null || monthlySecondsCompany === null) {
    return null;
  }
  return {
    maxConcurrentUser,
    maxConcurrentCompany,
    monthlySecondsUser: monthlySecondsUser * 60,
    monthlySecondsCompany: monthlySecondsCompany * 60,
  };
}
