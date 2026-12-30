import { segmentNameKey, type SegmentActuals } from './reportableSegments';

const TABLE = /報告セグメントごとの売上高[、,]利益又は損失[、,]資産[、,]?(?:負債[、,]?)?その他の(?:項目の)?金額に関する情報/u;
const PERIOD = /^(前|当)連結会計年度[^\n]*?至\s*(\d{4})年[^\n]*$/gmu;
const unitOf = { 円: 1, 千円: 1000, 百万円: 1_000_000 } as const;
const METRICS = {
  revenue: /^外部顧客へ(?:の)?\s*売上高\s+(.+)$/mu,
  operatingIncome: /^セグメント利益(?:\s*又は損\s*失)?(?:\(△\))?\s+(.+)$/mu,
  totalAssets: /^セグメント資産\s+(.+)$/mu,
  depreciation: /^減価償却費\s+(.+)$/mu,
} as const;

function orderedNames(header: string, names: string[]): string[] {
  const key = segmentNameKey(header);
  const positions = names.map((name) => ({ name, at: key.indexOf(segmentNameKey(name)) }));
  return positions.some(({ at }) => at < 0) || new Set(positions.map(({ at }) => at)).size !== names.length
    ? [] : positions.sort((a, b) => a.at - b.at).map(({ name }) => name);
}

function verifiedNumbers(cells: string, count: number, unit: number, hasOther: boolean): number[] | null {
  const tokens = cells.trim().split(/\s+/u);
  const fullWidth = count + (hasOther ? 5 : 3);
  if (tokens.length !== fullWidth && (hasOther || tokens.length !== count + 1)) return null;
  const numbers = tokens.map((token) => /^[△▲-]?\d[\d,]*$/u.test(token)
    ? Number(token.replace(/^[△▲]/u, '-').replace(/,/gu, ''))
    : /^[−－—―-]$/u.test(token) ? null : undefined);
  if (numbers.some((n) => n === undefined || (n !== null && !Number.isSafeInteger(n * unit)))) return null;
  const lines = numbers.slice(0, count);
  const subtotal = numbers[count];
  if (lines.some((n) => n == null) || subtotal == null) return null;
  const sum = (lines as number[]).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - subtotal) > count) return null;
  if (tokens.length === fullWidth) {
    let base = subtotal;
    let offset = count + 1;
    if (hasOther) {
      const other = numbers[offset] ?? 0;
      const total = numbers[offset + 1];
      if (total == null || Math.abs(subtotal + other - total) > 1) return null;
      base = total;
      offset += 2;
    }
    const adjustment = numbers[offset] ?? 0;
    const consolidated = numbers[offset + 1];
    if (consolidated == null || Math.abs(base + adjustment - consolidated) > 1) return null;
  }
  return (lines as number[]).map((n) => n * unit);
}

export function filingSegmentTable(text: string, names: string[], fiscalYear: number): SegmentActuals[] {
  if (!names.length || new Set(names.map(segmentNameKey)).size !== names.length) return [];
  const normalized = text.normalize('NFKC');
  const tableAt = normalized.search(TABLE);
  if (tableAt < 0) return [];
  const section = normalized.slice(tableAt).split(/【関連情報】|^関連情報$|\(関連情報\)/mu)[0].slice(0, 18_000);
  const periods = [...section.matchAll(PERIOD)];
  // Some EDINET PDFs emit the table before its caption and place the first table before the section heading.
  const preceding = normalized.slice(Math.max(0, tableAt - 4400), tableAt);
  const lastPage = preceding.split(/-- \d+ of \d+ --/u).at(-1) ?? '';
  const captionsFollowTables = METRICS.revenue.test(lastPage) && (METRICS.totalAssets.test(lastPage) || METRICS.operatingIncome.test(lastPage));

  const entries = new Map<string, SegmentActuals['rows']>(names.map((name) => [name, []]));
  for (const [index, period] of periods.entries()) {
    const year = Number(period[2]);
    if (year !== (period[1] === '当' ? fiscalYear : fiscalYear - 1)) continue;
    const region = captionsFollowTables
      ? index === 0 ? lastPage : section.slice(periods[index - 1].index + periods[index - 1][0].length, period.index)
      : section.slice(period.index, periods[index + 1]?.index ?? section.length);
    const unit = /\(単位\s*:\s*(百万円|千円|円)\)/u.exec(region)?.[1] as keyof typeof unitOf | undefined;
    const sales = METRICS.revenue.exec(region);
    if (!unit || !sales) continue;
    // The header identifies the extra segment and overall total columns explicitly.
    const beforeSales = region.slice(0, sales.index);
    const tableCaption = [...beforeSales.matchAll(/^報告セグメント[ \t]*$/gmu)].at(-1);
    if (!tableCaption) continue;
    const header = beforeSales.slice(tableCaption.index).split(/^売上高$/mu)[0];
    const hasOther = /^その他(?:\s|$)/mu.test(header) && /合計/.test(header) && /調整額/.test(header);
    const order = orderedNames(header, names);
    if (!order.length) continue;
    const revenue = verifiedNumbers(sales[1], names.length, unitOf[unit], hasOther);
    const profit = verifiedNumbers(METRICS.operatingIncome.exec(region)?.[1] ?? '', names.length, unitOf[unit], hasOther);
    const assets = verifiedNumbers(METRICS.totalAssets.exec(region)?.[1] ?? '', names.length, unitOf[unit], hasOther);
    if (!revenue) continue;
    const depreciation = verifiedNumbers(METRICS.depreciation.exec(region)?.[1] ?? '', names.length, unitOf[unit], hasOther);
    order.forEach((name, pos) => entries.get(name)?.push({
      year, revenue: revenue[pos], operatingIncome: profit?.[pos], totalAssets: assets?.[pos],
      ...(depreciation && depreciation[pos] >= 0 ? { depreciation: depreciation[pos] } : {}),
    }));
  }
  // A second table for the same period may use a different segment basis. Avoid a positional guess.
  return Array.from(entries, ([name, rows]) => ({
    name, rows: rows.filter(({ year }) => rows.filter((row) => row.year === year).length === 1),
  })).filter(({ rows }) => rows.length > 0);
}

export function filingOverview(text: string, names: string[]): Map<string, string> {
  const headings = [...text.matchAll(/[〔［【\[（(]\s*([^〕］】\]）)]{1,100}?事業)\s*[〕］】\]）)]/gu)];
  const summaries = new Map<string, string>();
  for (const [index, heading] of headings.entries()) {
    const key = segmentNameKey(heading[1]);
    if (!names.some((name) => segmentNameKey(name) === key) || summaries.has(key)) continue;
    const start = (heading.index ?? 0) + heading[0].length;
    const description = text.slice(start, headings[index + 1]?.index ?? start + 900)
      .replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim();
    const sentence = description.match(/^.{8,230}?(?:。|製造・販売しています。)/u)?.[0];
    if (sentence) summaries.set(key, sentence);
  }
  const segmentOverview = text.normalize('NFKC').match(/報告セグメントの概要([\s\S]{1,6000}?)(?=報告セグメントごとの売上高)/u)?.[1];
  if (segmentOverview) {
    const lines = [...segmentOverview.matchAll(/^([^:\n]{2,60}事業)\s*:/gmu)];
    for (const [i, heading] of lines.entries()) {
      const key = segmentNameKey(heading[1]);
      if (!names.some(name => segmentNameKey(name) === key) || summaries.has(key)) continue;
      const summary = segmentOverview.slice(heading.index + heading[0].length, lines[i+1]?.index)
        .replace(/\n\d+\s*$/u,'').replace(/\s*\n\s*/g,'').trim().slice(0,240);
      if (summary) summaries.set(key,summary);
    }
  }
  // The PDF note also discloses a separate principal-products table.
  const section = text.split(/報告セグメント\s+主要な製品/u)[1]?.split(/報告セグメントごとの売上高/u)[0] ?? '';
  const outline = text.normalize('NFKC').replace(/\s+/gu, ' ')
    .match(/(?:^|\s)([^。]+?(?:[一二三四五六七八九十0-9]+つ|[一二三四五六七八九十0-9]+事業)を報告セグメントとして[^。]*。)/u)?.[1];
  if (outline) {
    let remaining = outline.replace(/^.*?当社(?:グループ)?は、/u, '');
    while (remaining) {
      const next = names.map((name) => ({ name, at: remaining.indexOf(name) }))
        .filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      const { name, at } = next;
      const key = segmentNameKey(name);
      const description = remaining.slice(0, at).replace(/^[、\s]+/u, '').replace(/\s+/gu, '');
      if (description.length >= 4 && description.length <= 160 && !summaries.has(key)) {
        summaries.set(key, `${description}事業。`);
      }
      remaining = remaining.slice(at + name.length);
    }
  }
  const lines = section.split(/\n/u);
  for (const name of names) {
    const key = segmentNameKey(name);
    if (summaries.has(key)) continue;
    const index = lines.findIndex((line) => line.trim().startsWith(name));
    if (index < 0) continue;
    const next = lines.slice(index + 1).findIndex((line) => names.some((item) => line.trim().startsWith(item)));
    const description = lines[index].trim().slice(name.length) + lines.slice(index + 1, next < 0 ? index + 3 : index + 1 + next).join('');
    const clean = description.split(/[０-９0-9]+[．.]/u)[0].replace(/\s+/gu, '').slice(0, 160);
    if (clean.length >= 8) summaries.set(key, `主な製品・サービスは${clean}。`);
  }
  return summaries;
}
