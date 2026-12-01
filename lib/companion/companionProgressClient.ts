/* 進行判定に使うSTAGE3・4の保存状態を読む（読み取りのみ・AIは呼ばない）。失敗や未ログインは null（不明）。 */
import type { ProgressFacts, Stage3Status, Stage4Status } from './companionProgressFacts';

export type ProgressFactsRequest = {
  companyId: string;
  strategyId: string;
  getAccessToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
};

const STAGE3_STATUSES: readonly Stage3Status[] = ['not_started', 'in_progress', 'confirmed'];
const STAGE4_STATUSES: readonly Stage4Status[] = ['not_started', 'saved', 'adopted', 'started'];

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

export async function requestProgressFacts(req: ProgressFactsRequest): Promise<ProgressFacts | null> {
  const doFetch = req.fetchImpl ?? fetch;
  try {
    const token = await req.getAccessToken();
    if (!token) return null;
    const query = new URLSearchParams({ companyId: req.companyId, strategyId: req.strategyId });
    const res = await doFetch(`/api/companion/progress-facts?${query.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { stage3?: unknown; stage4?: unknown };
    if (!oneOf(data.stage3, STAGE3_STATUSES) || !oneOf(data.stage4, STAGE4_STATUSES)) return null;
    return { stage3: data.stage3, stage4: data.stage4 };
  } catch {
    return null;
  }
}
