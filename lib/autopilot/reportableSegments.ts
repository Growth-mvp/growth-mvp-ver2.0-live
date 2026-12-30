import type { CsvRow } from '@/lib/autofill/edinetZip';

export type SegmentActuals = {
  name: string;
  summary?: string;
  conflicts?: import('@/lib/autofill/segmentConflicts').SegmentConflict[];
  rows: Array<Pick<import('@/types/strategy').FinancePLRow, 'year'> & Partial<Record<import('@/lib/autofill/filingCandidates').FinanceKey, number>>>;
};

const REPORTABLE_MEMBER = /(?:^|[_:])([A-Za-z][A-Za-z0-9]*ReportableSegmentsMember)(?=_|$)/;
const BAD_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

function plainText(value: string): string {
  return value.replace(/<[^>]*>/g, ' ').replace(/&(?:amp|#38);/g, '&')
    .replace(/&(?:nbsp|#160);/g, ' ').replace(/\s+/g, ' ').trim();
}

export function segmentNameKey(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function uniqueNames(values: string[]): string[] {
  const byName = new Map<string, string>();
  for (const value of values) {
    const name = plainText(value);
    const key = segmentNameKey(name);
    if (name && name.length <= 100 && !BAD_NAMES.has(key) && !byName.has(key)) byName.set(key, name);
  }
  return [...byName.values()];
}

/** Extract unquoted named operations only from a declaration with an explicit count. */
export function describedReportableNames(text: string): string[] {
  const overview = text.normalize('NFKC').match(/報告セグメントの概要([\s\S]{1,6000}?)(?=報告セグメントごとの売上高)/u)?.[1];
  const declaredCount = overview?.match(/([一二三四五六七八九十0-9]+)つ\s*を報告セグメントと/u)?.[1];
  if (overview && declaredCount) {
    const count = Number(declaredCount) || '一二三四五六七八九十'.indexOf(declaredCount) + 1;
    const names = uniqueNames([...overview.matchAll(/^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ーA-Za-z0-9]{2,48}事業)[ \t]*:/gmu)].map(m => m[1]));
    if (count > 0 && names.length === count) return names;
    const declared = overview.replace(/\s+/gu,'').split('。').find(sentence => /つを報告セグメントと/u.test(sentence));
    const quoted = uniqueNames([...declared?.matchAll(/「([^」]{2,60}事業)」/gu) ?? []].map(m => m[1]));
    if (count > 0 && quoted.length === count) return quoted;
  }
  for (const sentence of plainText(text).replace(/\s+/gu, '').split('。')) {
    const declaration = /^(.*?)(?:の)?([一二三四五六七八九十0-9０-９]+)つを報告セグメントと/u.exec(sentence);
    if (!declaration) continue;
    const countText = declaration[2].normalize('NFKC');
    const count = Number(countText) || '一二三四五六七八九十'.indexOf(countText) + 1;
    const names = uniqueNames([...declaration[1].matchAll(/(?:する|営む|行う)([\p{Script=Han}\p{Script=Katakana}ーA-Za-z0-9]{1,40}事業)(?=[、，,]|$)/gu)]
      .map((match) => match[1]));
    if (count > 0 && names.length === count) return names;
  }
  return [];
}

/** Uses a named declaration in the segment note, or the headings of a business description that explicitly uses those same divisions. */
export function reportableNames(rows: CsvRow[], businessText: string | null): string[] {
  for (const row of rows) {
    if (!row.elementId.endsWith(':DescriptionOfReportableSegmentsTextBlock') ||
        !/^CurrentYearDuration(?:$|_)/.test(row.contextId)) continue;
    const note = plainText(row.value);
    const list = /((?:「[^」]{1,100}」[\s、，,]*(?:及び|および|並びに|と)?\s*)+)\s*(?:の\s*[0-9０-９一二三四五六七八九十]+\s*(?:つ|区分|事業|セグメント))?\s*を\s*報告セグメントと/u.exec(note);
    const names = list ? uniqueNames([...list[1].matchAll(/「([^」]+)」/gu)].map((matched) => matched[1])) : describedReportableNames(note);
    if (names.length) return names;
  }

  if (!businessText) return [];
  const business = plainText(businessText);
  const division = /次の\s*([0-9０-９]+)\s*事業区分[^。]{0,450}セグメントの区分と同一/u.exec(business);
  if (!division) return [];
  const count = Number(division[1].normalize('NFKC'));
  const names = uniqueNames([...business.matchAll(/[〔［【\[（(]\s*([^〕］】\]）)]{1,100}?事業)\s*[〕］】\]）)]/gu)]
    .map((match) => match[1]));
  return count > 0 && count <= 24 && names.length === count ? names : [];
}

function attributes(tag: string): Record<string, string> {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)]
    .map((match) => [match[1], match[2] ?? match[3]]));
}

/** Resolve a member by the Japanese label linked to its XBRL element. Do not assign names by CSV order. */
export function segmentLabels(xml: string): Map<string, string> {
  const locators = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?loc\b([^>]+)\/?\s*>/gu)) {
    const a = attributes(match[1]);
    const member = REPORTABLE_MEMBER.exec(a['xlink:href']?.split('#').pop() ?? '')?.[1];
    if (member && a['xlink:label']) locators.set(a['xlink:label'], member);
  }
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?label\b([^>]*)>([^<]*)<\/(?:[\w.-]+:)?label\s*>/gu)) {
    const a = attributes(match[1]);
    if (a['xml:lang']?.startsWith('ja') && a['xlink:role'] === 'http://www.xbrl.org/2003/role/label' && a['xlink:label']) {
      labels.set(a['xlink:label'], plainText(match[2]));
    }
  }
  const names = new Map<string, string>();
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?labelArc\b([^>]+)\/?\s*>/gu)) {
    const a = attributes(match[1]);
    const member = locators.get(a['xlink:from']);
    const name = labels.get(a['xlink:to']);
    if (member && name) names.set(member, name);
  }
  return names;
}

type SegmentMetric = Exclude<keyof SegmentActuals['rows'][number], 'year'>;

/** Derive missing segment names from validated XBRL member labels and current-year segment facts. */
export function reportableNamesFromFacts(rows: CsvRow[], members: Map<string, string>): string[] {
  const candidates: string[] = [];
  for (const row of rows) {
    const period = /^CurrentYear(?:Duration|Instant)_(.+)$/u.exec(row.contextId);
    if (!period || row.unit !== '円' || !['連結', 'その他'].includes(row.scope) ||
        /(?:^|[_:])NonConsolidatedMember(?:_|$)/u.test(period[1])) continue;
    const member = REPORTABLE_MEMBER.exec(period[1])?.[1];
    const label = member ? members.get(member) : undefined;
    const metric = reading(row);
    if (label && (metric === 'revenue' || metric === 'operatingIncome' || metric === 'totalAssets')) {
      candidates.push(label);
    }
  }
  return uniqueNames(candidates);
}

function reading(row: CsvRow): SegmentMetric | undefined {
  const element = row.elementId.split(':').pop();
  const label = plainText(row.label);
  if (element === 'SalesToExternalCustomers' || element === 'RevenueFromExternalCustomers' || element === 'NetSalesToExternalCustomers' ||
      /^外部顧客(?:へ|から)の(?:売上高|売上収益|収益)(?:、|$)/u.test(label) ||
      (element === 'NetSales' && /(?:^|[_:])(?:ExternalCustomers|ExternalCustomer|ExternalSales)Member(?:_|$)/u.test(row.contextId))) return 'revenue';
  if (element === 'DepreciationSegmentInformation' || /^減価償却費(?:、|$)/u.test(label)) return 'depreciation';
  if (element === 'SegmentAssets' || /^セグメント資産(?:、|$)/u.test(label)) return 'totalAssets';
  if (element === 'SegmentProfitLoss' || element === 'OperatingIncome' ||
      /^セグメント(?:利益|損失)/u.test(label)) return 'operatingIncome';
  return undefined;
}

export function segmentValues(
  rows: CsvRow[], year: number, names: string[], members: Map<string, string>,
): SegmentActuals[] {
  const namesByKey = new Map(names.map((name) => [segmentNameKey(name), name]));
  const values = new Map<string, { name: string; year: number; metric: SegmentMetric; value: number | null }>();
  for (const row of rows) {
    const period = /^(CurrentYear|Prior1Year)(Duration|Instant)_(.+)$/u.exec(row.contextId);
    if (!period || row.unit !== '円' || !['連結', 'その他'].includes(row.scope) ||
        /(?:^|[_:])NonConsolidatedMember(?:_|$)/u.test(period[3])) continue;
    const member = REPORTABLE_MEMBER.exec(period[3])?.[1];
    const label = member && members.get(member);
    const alias = label && names.filter((name) => segmentNameKey(name).replace(/事業$/u, '') === segmentNameKey(label).replace(/事業$/u, ''));
    const name = label && (namesByKey.get(segmentNameKey(label)) ?? (alias && alias.length === 1 ? alias[0] : undefined));
    const metric = reading(row);
    if (!name || !metric || (metric === 'totalAssets') !== (period[2] === 'Instant') || !/^[+-]?\d[\d,]*$/u.test(row.value.trim())) continue;
    const value = Number(row.value.replace(/,/g, ''));
    if (!Number.isSafeInteger(value) || (metric === 'depreciation' && value < 0)) continue;
    const fiscalYear = period[1] === 'Prior1Year' ? year - 1 : year;
    const key = JSON.stringify([name, fiscalYear, metric]);
    const previous = values.get(key);
    values.set(key, { name, year: fiscalYear, metric, value: previous && previous.value !== value ? null : value });
  }
  const result = new Map<string, Map<number, SegmentActuals['rows'][number]>>();
  for (const { name, year: rowYear, metric, value } of values.values()) {
    if (value === null) continue;
    const byYear = result.get(name) ?? new Map();
    const row = byYear.get(rowYear) ?? { year: rowYear };
    row[metric] = value;
    byYear.set(rowYear, row);
    result.set(name, byYear);
  }
  return Array.from(result, ([name, byYear]) => ({ name, rows: [...byYear.values()].sort((a, b) => a.year - b.year) }));
}
