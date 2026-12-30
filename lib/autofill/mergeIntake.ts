import type { AutofillCandidate } from './autofillStore';
import {
  FINANCE_KEYS,
  type FinanceKey,
  PL_KEYS,
  SEGMENT_BS_KEYS,
  type SegmentItemCandidate,
  type SegmentBSCandidate,
  type FinanceYearCandidate,
} from './filingCandidates';
import { mergePolicy, fillDetails } from './management';
import { segmentNameKey } from '@/lib/autopilot/reportableSegments';
import { uniqueSources } from './publicCandidate';
import { segmentCellKey, segmentConflictMessage, type SegmentConflict } from './segmentConflicts';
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
  const conflicts = new Map<string, SegmentConflict>();
  const sources = new Map<string, string>();
  for (const c of all)
    for (const conflict of c.segmentConflicts ?? []) {
      conflicts.set(segmentCellKey(conflict.name, conflict.year, conflict.field), conflict);
    }
  function mergeAmount<K extends string>(
    kind: 'segmentPL' | 'segmentBS',
    name: string,
    rawName: string,
    row: { year: number } & Partial<Record<K, number>>,
    column: K,
    field: FinanceKey,
    amount: number | undefined,
    source: AutofillCandidate,
  ) {
    const cell = segmentCellKey(name, row.year, field);
    if (conflicts.has(cell)) return;
    if (amount === undefined) return;
    const originKey = JSON.stringify([kind, rawName, row.year, field]);
    const finalKey = JSON.stringify([kind, name, row.year, field]);
    const evidence = source.evidence?.[originKey];
    const firstSource = source.sources?.[0];
    const sourceLabel =
      firstSource?.source === 'DOCUMENT'
        ? firstSource.fileName
        : firstSource?.source === 'WEB'
          ? firstSource.url
          : firstSource?.docId;
    const ref = evidence?.ref || ('docId' in source ? source.docId : sourceLabel) || '資料';
    const prior = row[column];
    if (prior === undefined) {
      Object.assign(row, { [column]: amount });
      sources.set(cell, ref);
      if (evidence && out.evidence) out.evidence[finalKey] = evidence;
    } else if (prior !== amount) {
      conflicts.set(cell, {
        name,
        year: row.year,
        field,
        amounts: [prior, amount],
        refs: [sources.get(cell) ?? '資料', ref],
      });
      delete row[column];
      if (out.evidence) delete out.evidence[finalKey];
    }
  }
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
          mergeAmount('segmentPL', item.name!, i.name, row, field, k, r[field], c);
        }
      }
      item.byYear = rows.sort((a, b) => a.year - b.year).slice(-5);
      if (item.byYear.length) {
        item.sales = item.byYear.at(-1)?.sales;
        item.operatingIncome = item.byYear.at(-1)?.operatingIncome;
      }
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
        for (const k of SEGMENT_BS_KEYS) mergeAmount('segmentBS', item.name, b.name, row, k, k, r[k], c);
      }
      bs.set(key, item);
    }
  }
  out.segmentConflicts = [...conflicts.values()];
  out.issues = [...new Set([...out.issues, ...out.segmentConflicts.map(segmentConflictMessage)])];
  // No evidence is retained for a withheld cell, including aliases that normalize to the same name.
  for (const key of Object.keys(out.evidence ?? {})) {
    const [, name, year, field] = JSON.parse(key);
    if (name && conflicts.has(segmentCellKey(name, year, field))) delete out.evidence![key];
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
