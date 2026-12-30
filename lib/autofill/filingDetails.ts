import type { CsvRow } from './edinetZip';
import { filingOverview, filingSegmentTable } from '@/lib/autopilot/filingSegmentTable';
import {
  describedReportableNames,
  reportableNames,
  reportableNamesFromFacts,
  segmentNameKey,
  segmentValues,
  type SegmentActuals,
} from '@/lib/autopilot/reportableSegments';
import { PL_KEYS, SEGMENT_BS_KEYS } from './filingCandidates';
import { segmentCellKey, type SegmentConflict } from './segmentConflicts';
import { operatingBasis } from '@/utils/stage1/importers/statementRows';

/** Merge by unique disclosed name and fiscal year, never by the order of a narrative. */
export function combineDisclosures(groups: SegmentActuals[][], latest: number) {
  const map = new Map<string, SegmentActuals>();
  const conflicts = new Map<string, SegmentConflict>();
  for (const group of groups)
    for (const segment of group)
      for (const conflict of segment.conflicts ?? []) {
        conflicts.set(segmentCellKey(conflict.name, conflict.year, conflict.field), conflict);
      }
  for (const group of groups)
    for (const { name, summary, rows } of group) {
      const key = segmentNameKey(name);
      const entry: SegmentActuals = map.get(key) ?? { name, rows: [] };
      entry.summary ||= summary;
      for (const row of rows) {
        if (row.year > latest || row.year <= latest - 5) continue;
        const current = entry.rows.find((r) => r.year === row.year) ?? { year: row.year };
        if (!entry.rows.includes(current)) entry.rows.push(current);
        for (const field of [...PL_KEYS, ...SEGMENT_BS_KEYS]) {
          const id = segmentCellKey(name, row.year, field);
          if (conflicts.has(id)) {
            delete current[field];
            continue;
          }
          const incoming = row[field];
          if (incoming === undefined) continue;
          const prior = current[field];
          if (prior !== undefined && prior !== incoming) {
            conflicts.set(id, { name, year: row.year, field, amounts: [prior, incoming] });
            delete current[field];
          } else {
            current[field] = incoming;
          }
        }
      }
      entry.rows.sort((a, b) => a.year - b.year);
      map.set(key, entry);
    }
  return Array.from(map.values())
    .slice(0, 24)
    .map((segment) => {
      const blocked = [...conflicts.values()].filter((c) => segmentNameKey(c.name) === segmentNameKey(segment.name));
      segment.rows = segment.rows.filter((row) => Object.keys(row).length > 1);
      if (blocked.length) segment.conflicts = blocked;
      return segment;
    });
}

export function filingDetails(
  rows: CsvRow[],
  year: number,
  labels: Map<string, string>,
  business: string | null,
  pdf: string,
) {
  const note = rows
    .filter(
      (r) => r.elementId.endsWith('TextBlock') && r.contextId.startsWith('CurrentYear') && /Segment/.test(r.elementId),
    )
    .map((r) => r.value)
    .join('\n');
  const declared = reportableNames(rows, business);
  const names = [
    ...new Map(
      [...declared, ...reportableNamesFromFacts(rows, labels), ...describedReportableNames(pdf)].map((n) => [
        segmentNameKey(n),
        n,
      ]),
    ).values(),
  ].slice(0, 24);
  const basis = operatingBasis(note + pdf);
  const tagged = segmentValues(
    rows.filter((r) => basis || !(/SegmentProfitLoss/.test(r.elementId) || /^セグメント(?:利益|損失)/.test(r.label))),
    year,
    names,
    labels,
  );
  const table = filingSegmentTable(pdf, names, year);
  if (!basis) for (const s of table) for (const r of s.rows) delete r.operatingIncome;
  const descriptions = filingOverview(business ?? '', names);
  const others = filingOverview(pdf, names);
  const segments = names.map((name) => ({
    name,
    summary: descriptions.get(segmentNameKey(name)) ?? others.get(segmentNameKey(name)),
    rows: [],
  }));
  return combineDisclosures([segments, tagged, table], year);
}
