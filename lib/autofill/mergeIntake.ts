import type { AutofillCandidate } from './autofillStore';
import {
  FINANCE_KEYS,
  canApplyFinanceCell,
  financeEvidenceKey,
  financeTableOf,
  hasFinanceValue,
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
  out.financeReview = [...new Set(all.flatMap((c) => c.financeReview ?? []))];
  out.sources = uniqueSources(all.flatMap((c) => c.sources ?? []));
  out.policy = mergePolicy(...all.map((c) => c.policy));
  out.evidence = {};
  out.profile.fields = {};
  out.profileExtra = {};
  // Prefer an eligible field when an earlier source contains an empty or held reading.
  for (const c of all.slice().reverse()) {
    for (const [key, field] of Object.entries(c.profile.fields)) {
      if (field && !field.requiresSourceReview && (typeof field.value === 'boolean' || field.value?.trim())) {
        Object.assign(out.profile.fields, { [key]: field });
      }
    }
    for (const [key, field] of Object.entries(c.profileExtra)) {
      if (field && !field.requiresSourceReview && (typeof field.value === 'string' ? field.value.trim() : hasFinanceValue(field.value))) {
        Object.assign(out.profileExtra, { [key]: field });
      }
    }
  }
  const finance = new Map<number, FinanceYearCandidate>();
  const items = new Map<string, SegmentItemCandidate>();
  const bs = new Map<string, SegmentBSCandidate>();
  const conflicts = new Map<string, SegmentConflict>();
  const sources = new Map<string, { ref: string; usable: boolean }>();
  const companySources = new Map<string, { usable: boolean; authoritative: boolean }>();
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
    if (!hasFinanceValue(amount)) return;
    const originKey = JSON.stringify([kind, rawName, row.year, field]);
    const finalKey = JSON.stringify([kind, name, row.year, field]);
    const evidence = source.evidence?.[originKey];
    const usable = canApplyFinanceCell(source, kind, rawName, row.year, field);
    const firstSource = source.sources?.[0];
    const sourceLabel =
      firstSource?.source === 'DOCUMENT'
        ? firstSource.fileName
        : firstSource?.source === 'WEB'
          ? firstSource.url
          : firstSource?.docId;
    const ref = evidence?.ref || ('docId' in source ? source.docId : sourceLabel) || '資料';
    const prior = row[column];
    const previous = sources.get(cell);
    if (prior === undefined || (!previous?.usable && usable)) {
      Object.assign(row, { [column]: amount });
      sources.set(cell, { ref, usable });
      if (evidence) out.evidence![finalKey] = evidence;
      else delete out.evidence![finalKey];
    } else if (prior !== amount && previous?.usable === usable) {
      conflicts.set(cell, {
        name,
        year: row.year,
        field,
        amounts: [prior, amount],
        refs: [previous.ref, ref],
      });
      delete row[column];
      if (out.evidence) delete out.evidence[finalKey];
    }
  }
  const preferOfficial = all.some((c) => c.segments?.items.some((i) => !i.proposed && i.name));
  for (const c of all) {
    for (const r of c.finance) {
      const row: FinanceYearCandidate = finance.get(r.year) ?? { year: r.year };
      const scopes = (r: FinanceYearCandidate, source?: AutofillCandidate) =>
        FINANCE_KEYS.filter((k) => source
          ? canApplyFinanceCell(source, financeTableOf(k), null, r.year, k)
          : companySources.get(financeEvidenceKey(financeTableOf(k), null, r.year, k))?.usable)
          .map((k) => r[k]?.consolidation).filter((v) => v === 'CONSOLIDATED' || v === 'NON_CONSOLIDATED');
      if (new Set([...scopes(row), ...scopes(r, c)]).size > 1) {
        out.issues.push(r.year + '年は連結と単体が混在するため、別の表の値を足していません。');
        continue;
      }
      for (const k of FINANCE_KEYS) {
        const prior = row[k],
          incoming = r[k];
        if (!incoming || !hasFinanceValue(incoming.value)) continue;
        const table = financeTableOf(k);
        const id = financeEvidenceKey(table, null, r.year, k);
        const evidence = c.evidence?.[id];
        const usable = canApplyFinanceCell(c, table, null, r.year, k);
        const authoritative = incoming.source.source === 'EDINET';
        const previous = companySources.get(id);
        if (!prior || (usable && !previous?.usable) ||
            (usable && authoritative && !previous?.authoritative) ||
            (usable && !previous?.authoritative && prior.consolidation === 'UNKNOWN' && incoming.consolidation !== 'UNKNOWN')) {
          row[k] = incoming;
          companySources.set(id, { usable, authoritative });
          if (evidence && !authoritative) out.evidence![id] = evidence;
          else delete out.evidence![id];
        } else if (previous?.usable && usable && prior.value !== incoming.value && !previous.authoritative && evidence) {
          const current = out.evidence![id];
          if (current) out.evidence![id] = { ...current, requiresSourceReview: true, reviewable: false };
          out.issues.push('要確認 ' + r.year + ' ' + k + '：' + prior.value + '円 / ' + incoming.value + '円');
        }

      }
      finance.set(row.year, row);
    }
    for (const i of c.segments?.items ?? []) {
      if (!i.name || i.name in Object.prototype || (preferOfficial && i.proposed)) continue;
      const key = segmentNameKey(i.name);
      const existing = items.get(key);
      const item: SegmentItemCandidate = existing?.requiresSourceReview && !i.requiresSourceReview
        ? fillDetails({ ...i, byYear: existing.byYear ?? [] }, i)
        : fillDetails(existing ?? { ...i, byYear: [] }, i.requiresSourceReview ? undefined : i);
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
  for (const c of all) {
    for (const [id, evidence] of Object.entries(c.evidence ?? {})) {
      const [, name] = JSON.parse(id);
      if (name === null && companySources.get(id)?.authoritative) continue;
      if (!out.evidence![id] && evidence.requiresSourceReview) out.evidence![id] = { ...evidence, reviewable: false };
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
