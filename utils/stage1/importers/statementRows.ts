import type { Stage1ImportCandidate as Candidate } from '@/types/strategy';
import { filingOverview, filingSegmentTable } from '@/lib/autopilot/filingSegmentTable';
import { describedReportableNames, segmentNameKey } from '@/lib/autopilot/reportableSegments';
import type { PdfPageText } from './pdfImporter';

const labels = new Map(
  Object.entries({
    売上高: 'revenue',
    売上収益: 'revenue',
    売上原価: 'cogs',
    売上総利益: 'grossProfit',
    販売費及び一般管理費合計: 'sga',
    販売費及び一般管理費: 'sga',
    営業利益: 'operatingIncome',
    営業損失: 'operatingIncome',
    営業利益又は営業損失: 'operatingIncome',
    支払利息: 'interest',
    法人税等合計: 'tax',
    親会社株主に帰属する当期純利益: 'netIncome',
    親会社株主に帰属する当期純損失: 'netIncome',
    親会社株主に帰属する当期純利益又は親会社株主に帰属する当期純損失: 'netIncome',
    現金及び預金: 'cash',
    受取手形及び売掛金: 'ar',
    棚卸資産: 'inventory',
    支払手形及び買掛金: 'ap',
    資産合計: 'totalAssets',
    負債純資産合計: 'totalAssets',
    株主資本合計: 'equity',
    純資産合計: 'netAssets',
    固定資産合計: 'fixedAssets',
  }),
);

/** Comparative financial statements. Each column must carry its own fiscal end. */
export function statementRows(pages: PdfPageText[]): Candidate[] {
  const all = pages.map((p) => p.text).join('\n');
  const consolidated = /前連結会計年度/.test(all);
  const scope = consolidated ? 'CONSOLIDATED' : 'NON_CONSOLIDATED';
  const result: Candidate[] = [];
  for (const { text, pageNumber } of pages) {
    if (/予想|計画値|四半期|中間連結/.test(text)) continue;
    const units = new Set(Array.from(text.matchAll(/単位\s*:\s*(百万円|千円|円)/g), (m) => m[1]));
    if (units.size !== 1) continue;
    const [sheetUnit] = units;
    const bs = /^(?:資産の部|負債の部|純資産の部)$/m.test(text);
    const cf = /^営業活動によるキャッシュ・フロー/m.test(text);
    if (!bs && !cf && !/損益計算書|^売上総利益\s/m.test(text)) continue;
    const dates = [
      ...text.matchAll(
        /(前|当)(連結会計年度|事業年度)\s*\(\s*(?:自\s*\d{4}年\d+月\d+日\s*至\s*)?(\d{4})年(\d+月\d+日)\)/gu,
      ),
    ];
    if (
      dates.length !== 2 ||
      dates[0][1] !== '前' ||
      dates[1][1] !== '当' ||
      dates.some((d) => (d[2] === '連結会計年度') !== consolidated) ||
      Number(dates[0][3]) + 1 !== Number(dates[1][3]) ||
      dates[0][4] !== dates[1][4]
    )
      continue;
    for (const [index, line] of text.split('\n').entries()) {
      const [label, ...values] = line
        .trim()
        .replace(/※\d+(?:,※?\d+)*\s*/gu, '')
        .split(/\s+/);
      const key = label.replace(/\(△\)$/, '');
      const field = cf
        ? key === '減価償却費'
          ? 'depreciation'
          : undefined
        : !consolidated && /^当期純(利益|損失)$/.test(key)
          ? 'netIncome'
          : labels.get(key);
      if (
        !field ||
        values.length !== 2 ||
        !values.every((v) => /^(?:[△▲−-]?(?:\d{1,3}(?:,\d{3})+|\d+)|[-−―])$/.test(v))
      )
        continue;
      values.forEach((token, i) => {
        const value = Number(token.replace(/^[△▲−]/, '-').replace(/,/g, ''));
        if (!Number.isSafeInteger(value) || (key.endsWith('損失') && !key.includes('又は') && value > 0)) return;
        const sourceRef = 'PDF:P' + pageNumber + ' L' + (index + 1) + ' C' + (i + 1) + ' ' + label;
        result.push({
          kind: bs ? 'companyBS' : 'companyPL',
          year: Number(dates[i][3]),
          fields: { [field]: value },
          checked: true,
          scope,
          sheetUnit,
          confidence: 0.5,
          sourceRef,
          fieldRefs: { [field]: sourceRef },
        });
      });
    }
  }
  const year = Math.max(...result.map((c) => c.year!));
  const names = describedReportableNames(all);
  if (consolidated && names.length && Number.isFinite(year)) {
    const descriptions = filingOverview(all, names);
    const op = operatingBasis(all);
    for (const item of filingSegmentTable(all, names, year)) {
      for (const { year: y, revenue, operatingIncome, totalAssets, depreciation } of item.rows) {
        const page = pages.find((p) => /外部顧客へ(?:の)?\s*売上高/u.test(p.text) && p.text.includes('至' + ' ' + y + '年'));
        const sourceRef = page ? 'PDF:P' + page.pageNumber : 'PDF:セグメント情報';
        const common = {
          segmentName: item.name,
          summary: descriptions.get(segmentNameKey(item.name)),
          year: y,
          sourceRef,
          scope: 'CONSOLIDATED' as const,
          sheetUnit: '円',
          confidence: 0.5,
          checked: true,
        };
        result.push(
          {
            ...common,
            kind: 'segmentPL',
            fields: { revenue, depreciation, operatingIncome: op ? operatingIncome : undefined },
          },
          { ...common, kind: 'segmentBS', fields: { totalAssets } },
        );
      }
    }
  }
  return result;
}

export function operatingBasis(text: string) {
  return /セグメント(?:の)?利益[^。]{0,60}営業(?:利益|損失)(?:ベース|と一致|に調整)/u.test(text.replace(/\s/g, ''));
}
