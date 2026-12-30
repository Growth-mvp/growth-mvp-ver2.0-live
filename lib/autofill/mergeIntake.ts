import type { AutofillCandidate } from './autofillStore';
import {
  FINANCE_KEYS,
  PL_KEYS,
  SEGMENT_BS_KEYS,
  type SegmentItemCandidate,
  type SegmentBSCandidate,
  type FinanceYearCandidate,
} from './filingCandidates';
import { mergePolicy, fillDetails } from './management';
import { segmentNameKey } from '@/lib/autopilot/reportableSegments';
import { uniqueSources } from './publicCandidate';
import { normalizeCompanyName } from './edinetIdentify';

/** Caller passes preferred source first. Different named issuers must never contribute. */
export function mergeIntake<T extends AutofillCandidate>(first: T, ...others: AutofillCandidate[]): T {
  const issuer = [first, ...others].find((c) => c.filer.name)?.filer;
  const all = [first, ...others].filter(
    (c) => !c.filer.name || !issuer || normalizeCompanyName(issuer.name) === normalizeCompanyName(c.filer.name),
  );
  const out = { ...first, profile: { ...first.profile } };
  if (issuer) out.filer = issuer;
  out.issues = [...new Set(all.flatMap((c) => c.issues))];
  out.sources = uniqueSources(all.flatMap((c) => c.sources ?? []));
  out.policy = mergePolicy(...all.map((c) => c.policy));
  out.evidence = Object.assign(
    {},
    ...all
      .slice()
      .reverse()
      .map((c) => c.evidence),
  );
  out.profile.fields = Object.assign(
    {},
    ...all
      .slice()
      .reverse()
      .map((c) => c.profile.fields),
  );
  out.profileExtra = Object.assign(
    {},
    ...all
      .slice()
      .reverse()
      .map((c) => c.profileExtra),
  );
  const finance = new Map<number, FinanceYearCandidate>();
  const items = new Map<string, SegmentItemCandidate>();
  const bs = new Map<string, SegmentBSCandidate>();
  const preferOfficial = all.some((c) => c.segments?.items.some((i) => !i.proposed && i.name));
  for (const c of all) {
    for (const r of c.finance) {
      const row: FinanceYearCandidate = finance.get(r.year) ?? { year: r.year };
      const scopes = (r: FinanceYearCandidate) =>
        FINANCE_KEYS.map((k) => r[k]?.consolidation).filter((v) => v === 'CONSOLIDATED' || v === 'NON_CONSOLIDATED');
      if (new Set([...scopes(row), ...scopes(r)]).size > 1) {
        out.issues.push(r.year + '年は連結と単体が混在するため、別の表の値を足していません。');
        continue;
      }
      for (const k of FINANCE_KEYS) {
        const prior = row[k],
          incoming = r[k];
        if (!incoming) continue;
        if (prior && prior.value !== incoming.value)
          out.issues.push('要確認 ' + r.year + ' ' + k + '：' + prior.value + '円 / ' + incoming.value + '円');
        if (!prior || (prior.consolidation === 'UNKNOWN' && incoming.consolidation !== 'UNKNOWN')) row[k] = incoming;
      }
      finance.set(row.year, row);
    }
    for (const i of c.segments?.items ?? []) {
      if (!i.name || i.name in Object.prototype || (preferOfficial && i.proposed)) continue;
      const key = segmentNameKey(i.name);
      const item: SegmentItemCandidate = fillDetails(items.get(key) ?? { ...i, byYear: [] }, i);
      const rows = (item.byYear ??= []);
      for (const r of i.byYear ?? []) {
        let row = rows.find((y) => y.year === r.year);
        if (!row) {
          row = { year: r.year };
          rows.push(row);
        }
        for (const k of PL_KEYS) {
          const field = k === 'revenue' ? 'sales' : k;
          row[field] ??= r[field];
        }
      }
      item.byYear = rows.sort((a, b) => a.year - b.year).slice(-5);
      item.sales = item.byYear.at(-1)?.sales ?? item.sales;
      item.operatingIncome = item.byYear.at(-1)?.operatingIncome ?? item.operatingIncome;
      items.set(key, item);
    }
    for (const b of c.segmentBS ?? []) {
      const key = segmentNameKey(b.name);
      const item: SegmentBSCandidate = bs.get(key) ?? { name: items.get(key)?.name ?? b.name, byYear: [] };
      for (const r of b.byYear) {
        let row = item.byYear.find((y) => y.year === r.year);
        if (!row) {
          row = { year: r.year };
          item.byYear.push(row);
        }
        for (const k of SEGMENT_BS_KEYS) row[k] ??= r[k];
      }
      bs.set(key, item);
    }
  }
  out.finance = [...finance.values()].sort((a, b) => a.year - b.year).slice(-5);
  out.segments = items.size
    ? {
        periodEnd: first.segments?.periodEnd ?? null,
        items: [...items.values()],
        issues: all.flatMap((c) => c.segments?.issues ?? []),
      }
    : null;
  out.segmentBS = [...bs.values()].map((s) => ({ ...s, byYear: s.byYear.sort((a, b) => a.year - b.year).slice(-5) }));
  return out;
}
