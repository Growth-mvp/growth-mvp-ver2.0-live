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
import { operatingBasis } from '@/utils/stage1/importers/statementRows';

/** Merge by unique disclosed name and fiscal year, never by the order of a narrative. */
export function combineDisclosures(groups: SegmentActuals[][], latest: number) {
  const map = new Map<string, SegmentActuals>();
  for (const group of groups)
    for (const { name, summary, rows } of group) {
      const key = segmentNameKey(name);
      const entry: SegmentActuals = map.get(key) ?? { name, rows: [] };
      entry.summary ||= summary;
      for (const row of rows) {
        if (row.year > latest || row.year <= latest - 5) continue;
        const current = entry.rows.find((r) => r.year === row.year);
        if (!current) entry.rows.push({ ...row });
        else
          for (const k of ['operatingIncome', 'depreciation', 'revenue', 'totalAssets'] as const) {
            if (row[k] !== undefined) current[k] ??= row[k];
          }
      }
      entry.rows.sort((a, b) => a.year - b.year);
      map.set(key, entry);
    }
  return Array.from(map.values()).slice(0, 24);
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
