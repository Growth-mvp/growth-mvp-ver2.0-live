import 'server-only';
import { downloadEdinetCsvZip, downloadEdinetFilingZip } from './edinetDocuments';
import { decodeEdinetText, parseEdinetCsv, readZipEntries } from './edinetZip';
import { extractFacts } from './xbrlFacts';
import { segmentLabels } from '@/lib/autopilot/reportableSegments';
import { readFilingPdf } from '@/lib/autopilot/readFilingPdf';
import { filingDetails } from './filingDetails';
import { statementRows } from '@/utils/stage1/importers/statementRows';
import { normalizePdfText } from '@/utils/stage1/importers/pdfImporter';
import { directPolicy } from './understand';
import { normalizeCompanyName } from './edinetIdentify';
import type { EdinetDocument } from './companyCandidates';

export async function loadAnnual(
  doc: EdinetDocument,
  periodEnd: string,
  apiKey: string,
  signal: AbortSignal,
  rich = true,
) {
  if (doc.withdrawn || doc.periodEnd !== periodEnd) throw Error('filing_period');
  const bounded: typeof fetch = (url, init) => fetch(url, { ...init, signal, cache: 'no-store' });
  const [rows, filing, pdf] = await Promise.all([
    downloadEdinetCsvZip(doc.docId, apiKey, bounded)
      .then((zip) => {
        const entries = readZipEntries(zip);
        const csv =
          entries.find((e) => /jpcrp.*asr.*\.csv$/i.test(e.name)) ??
          entries.find((e) => e.name.endsWith('.csv') && e.name.includes(doc.docId));
        return csv ? parseEdinetCsv(decodeEdinetText(csv.data)) : [];
      })
      .catch(() => []),
    rich
      ? downloadEdinetFilingZip(doc.docId, apiKey, bounded)
          .then(readZipEntries)
          .catch(() => [])
      : [],
    rich ? readFilingPdf(doc.docId, signal).catch(() => '') : '',
  ]);
  const facts = extractFacts(rows);
  if (facts.periodEnd && facts.periodEnd !== periodEnd) throw Error('filing_mismatch');
  if (
    facts.filerNameDei &&
    doc.filerName &&
    normalizeCompanyName(facts.filerNameDei) !== normalizeCompanyName(doc.filerName)
  )
    throw Error('filing_mismatch');
  if (!facts.periodEnd && !pdf) throw Error('filing_unavailable');
  const labels = new Map<string, string>();
  const html: string[] = [];
  for (const entry of filing) {
    if (!entry.name.includes('PublicDoc/')) continue;
    if (/[-_]lab\.xml$/i.test(entry.name))
      for (const [member, name] of segmentLabels(decodeEdinetText(entry.data))) labels.set(member, name);
    if (/\.html?$/i.test(entry.name)) html.push(decodeEdinetText(entry.data).replace(/<[^>]+>/g, ' '));
  }
  const year = Number(periodEnd.slice(0, 4));
  const body = html.join(' ') + '\n' + pdf;
  const business =
    facts.businessText ||
    body.match(
      /【事業の内容】\s*([\s\S]{3,12000}?)(?=\n当社グループの事業に関する|[^\n]{0,4}【関係会社の状況】)/u,
    )?.[1] ||
    null;
  if (business) facts.businessText = business.trim().slice(0, 12000);
  const disclosures = filingDetails(rows, year, labels, business, pdf);
  const pages = pdf
    .split(/-- \d+ of \d+ --/u)
    .map((text, i) => ({ text: normalizePdfText(text), pageNumber: i + 1, isPriority: true }));
  const policy = directPolicy(pages.map((p) => ({ ref: doc.docId + ' P' + p.pageNumber, text: p.text })));
  const verified = statementRows(pages);
  for (const c of verified) {
    if (!c.year || (c.year !== year && c.year !== year - 1) || c.segmentName || !c.sheetUnit) continue;
    const factor = ({ 円: 1, 千円: 1000, 百万円: 1000000 } as Record<string, number>)[c.sheetUnit];
    const table = c.kind === 'companyPL' ? facts.pl : facts.bs;
    if (!facts.consolidationConfirmed && !facts.standalone && !facts.checks.length && c.scope === 'CONSOLIDATED')
      facts.consolidationConfirmed = true;
    if (
      !(facts.standalone ? c.scope === 'NON_CONSOLIDATED' : facts.consolidationConfirmed && c.scope === 'CONSOLIDATED')
    )
      continue;
    const row = table.find((r) => r.year === c.year) ?? { year: c.year };
    for (const [k, v] of Object.entries(c.fields)) {
      if (typeof v === 'number' && Number.isSafeInteger(v * factor)) (row as Record<string, number>)[k] ??= v * factor;
    }
    if (!table.includes(row)) table.push(row);
  }
  return { rows, facts, disclosures, policy };
}
