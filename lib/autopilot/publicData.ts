import 'server-only';
import OpenAI from 'openai';
import { getCodeListIndex } from '@/lib/autofill/edinetCodeList';
import { downloadEdinetCsvZip, downloadEdinetFilingZip, listAnnualDocsForDate } from '@/lib/autofill/edinetDocuments';
import { findAnnualReportForPeriod, normalizeCompanyName, recentPeriodEnds } from '@/lib/autofill/edinetIdentify';
import { decodeEdinetText, parseEdinetCsv, readZipEntries } from '@/lib/autofill/edinetZip';
import { filingOverview, filingSegmentTable } from './filingSegmentTable';
import { readFilingPdf } from './readFilingPdf';
import { describedReportableNames, reportableNames, reportableNamesFromFacts, segmentLabels, segmentNameKey, segmentValues } from './reportableSegments';
import { mapEdinetIndustry } from '@/lib/autofill/industryMap';
import { extractFacts } from '@/lib/autofill/xbrlFacts';
import { buildWebProfileCandidate } from '@/lib/autofill/publicCandidate';
import { searchPublicCompanyProfile } from '@/lib/autofill/publicSearch';
import { publicDataSchema, stage1InputsSchema, type PublicData, type Snapshot, type Stage1Inputs } from './schema';

const SOURCE_BUDGET_MS = 25_000;
const UNAVAILABLE = 'EDINETから照合済みの財務実績を取得できませんでした。';

async function edinetData(companyName: string, needSegments: boolean, needBusiness: boolean, signal: AbortSignal) {
  const none = { business: null, financials: null, inputs: undefined, segmentSource: null };
  const apiKey = process.env.EDINET_API_KEY;
  if (!apiKey) return { ...none, notice: 'EDINET APIが未設定のため、公開財務を取得できませんでした。' };
  const fetchBounded: typeof fetch = (input, init) => fetch(input, { ...init, signal, cache: 'no-store' });
  const index = await getCodeListIndex({ fetchImpl: fetchBounded });
  const exact = index.search({ name: companyName })
    .filter((entry) => normalizeCompanyName(entry.name) === normalizeCompanyName(companyName));
  const filer = exact.length === 1 ? exact[0] : null;
  if (!filer?.fiscalYearEndMonth) return { ...none, notice: UNAVAILABLE };

  const [periodEnd] = recentPeriodEnds({ month: filer.fiscalYearEndMonth, day: filer.fiscalYearEndDay });
  if (!periodEnd) return { ...none, notice: UNAVAILABLE };
  const report = await findAnnualReportForPeriod({ edinetCode: filer.edinetCode, periodEnd }, {
    listDocs: async (day) => {
      signal.throwIfAborted();
      const docs = await listAnnualDocsForDate(day, apiKey, fetchBounded);
      return docs.filter((doc) => !doc.withdrawn);
    },
  });
  if (report.status !== 'FOUND') return { ...none, notice: UNAVAILABLE };
  const doc = report.amendments[0] ?? report.annual;
  const source = { kind: 'EDINET' as const, docId: doc.docId, periodEnd };
  const year = Number(periodEnd.slice(0, 4));
  const [structured, labels, pdfText] = await Promise.all([
    downloadEdinetCsvZip(doc.docId, apiKey, fetchBounded).then((zip) => {
      const entries = readZipEntries(zip);
      const csv = entries.find((entry) => /jpcrp.*asr.*\.csv$/i.test(entry.name))
        ?? entries.find((entry) => entry.name.endsWith('.csv') && entry.name.includes(doc.docId));
      if (!csv) return null;
      const rows = parseEdinetCsv(decodeEdinetText(csv.data));
      const facts = extractFacts(rows);
      return facts.periodEnd === periodEnd ? { rows, facts } : null;
    }).catch(() => null),
    needSegments ? downloadEdinetFilingZip(doc.docId, apiKey, fetchBounded)
      .then((zip) => {
        const found = new Map<string, string>();
        for (const entry of readZipEntries(zip)) {
          if (!/(?:^|\/)PublicDoc\/.*[-_]lab\.xml$/i.test(entry.name)) continue;
          for (const [member, label] of segmentLabels(decodeEdinetText(entry.data))) found.set(member, label);
        }
        return found;
      }).catch(() => new Map<string, string>()) : Promise.resolve(new Map<string, string>()),
    needSegments || needBusiness ? readFilingPdf(doc.docId, signal).catch(() => '') : Promise.resolve(''),
  ]);
  const rows = structured?.rows ?? [];
  const facts = structured?.facts;
  const actuals = facts?.consolidationConfirmed ? facts.pl
    .filter(({ revenue, operatingIncome }) => revenue !== undefined || operatingIncome !== undefined)
    .map(({ year, revenue, operatingIncome }) => ({
      year, revenueMJPY: revenue === undefined ? null : revenue / 1_000_000,
      operatingIncomeMJPY: operatingIncome === undefined ? null : operatingIncome / 1_000_000,
    })).sort((a, b) => b.year - a.year).slice(0, 5) : [];
  const declaredNames = needSegments ? reportableNames(rows, facts?.businessText ?? null).slice(0, 24) : [];
  // Some filings expose segment names only as XBRL member labels, not in the narrative disclosure text.
  const namesByKey = new Map<string, string>();
  for (const name of [...declaredNames, ...reportableNamesFromFacts(rows, labels), ...(needSegments ? describedReportableNames(pdfText) : [])]) {
    const key = segmentNameKey(name);
    if (!namesByKey.has(key)) namesByKey.set(key, name);
  }
  const names = [...namesByKey.values()].slice(0, 24);
  const taggedValues = segmentValues(rows, year, names, labels);
  const pdfValues = filingSegmentTable(pdfText, names, year);
  const summaries = filingOverview(facts?.businessText ?? pdfText, names);
  const pdfSummaries = filingOverview(pdfText, names);
  const segmentActuals = names.map((name) => {
    const key = segmentNameKey(name);
    const reported = pdfValues.find((segment) => segment.name === name);
    const structured = taggedValues.find((segment) => segment.name === name);
    return {
      name, summary: summaries.get(key) ?? pdfSummaries.get(key),
      rows: reported?.rows ?? structured?.rows ?? [],
    };
  });
  const pdfBusiness = pdfText.match(/【事業の内容】\s*([\s\S]*?)(?=\n当社グループの事業に関する|\n[^\n]{0,4}【関係会社の状況】)/u)?.[1];
  const text = (facts?.businessText || pdfBusiness)?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1600);
  const industry = mapEdinetIndustry(filer.industryName);
  const inputs: Stage1Inputs = {
    ticker: filer.secCode ?? undefined,
    isListed: filer.listed ? true : undefined,
    fiscalYearEnd: String(filer.fiscalYearEndMonth),
    industry: industry.status === 'MAPPED' ? industry.value : undefined,
    location: (facts?.address ?? filer.address).trim().slice(0, 180) || undefined,
    employees: facts?.employees && Number.isSafeInteger(facts.employees) && facts.employees > 0 ? facts.employees : undefined,
    segmentNames: names,
    segmentActuals,
    pl: facts?.consolidationConfirmed ? facts.pl.slice(-5) : undefined,
    bs: facts?.consolidationConfirmed ? facts.bs.slice(-5) : undefined,
  };
  return {
    inputs,
    business: text ? { text, source } : null,
    financials: actuals.length ? { source, actuals } : null,
    segmentSource: names.length ? { source, names } : null,
    notice: actuals.length ? null : UNAVAILABLE,
  };
}

async function webProfile(companyName: string, officialUrl?: string): Promise<{ business: PublicData['business']; inputs: Stage1Inputs } | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const result = await searchPublicCompanyProfile(new OpenAI({ apiKey: key }), companyName, undefined, undefined, officialUrl);
  if (result.status !== 'completed') return null;
  const found = buildWebProfileCandidate({ query: companyName, facts: result.facts, confirmedOn: result.confirmedOn });
  if (found.status !== 'FOUND') return null;
  const { businessContent, industry, location, employees } = found.candidate.profileExtra;
  if (businessContent?.source.source !== 'WEB' || !businessContent.source.url.startsWith('https://')) return null;
  return {
    business: { text: businessContent.value.slice(0, 1600), source: { kind: 'WEB', url: businessContent.source.url } },
    inputs: {
      industry: industry?.value,
      location: location?.value.trim().slice(0, 180) || undefined,
      employees: employees?.value,
    },
  };
}

export async function collectPublicData(snapshot: Snapshot, requestSignal: AbortSignal, officialUrl?: string): Promise<{ evidence: PublicData; stage1Inputs?: Stage1Inputs } | undefined> {
  const needBusiness = !snapshot.business;
  const needFinance = !snapshot.actuals.length;
  const needSegments = snapshot.needsSegmentData ?? !snapshot.segments.length;
  if (!needBusiness && !needFinance && !needSegments && !officialUrl) return undefined;

  const lookupSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(SOURCE_BUDGET_MS)]);
  const [filing, web] = await Promise.all([
    (needBusiness || needFinance || needSegments) ? edinetData(snapshot.companyName, needSegments, needBusiness, lookupSignal).catch(() => ({
      business: null, financials: null, inputs: undefined, segmentSource: null, notice: UNAVAILABLE,
    })) : Promise.resolve(null),
    (needBusiness || officialUrl) ? webProfile(snapshot.companyName, officialUrl).catch(() => null) : Promise.resolve(null),
  ]);
  requestSignal.throwIfAborted();
  const business = (officialUrl ? web?.business : undefined) ?? (needBusiness ? filing?.business ?? web?.business ?? null : null);
  const parsed = publicDataSchema.safeParse({
    companyName: snapshot.companyName,
    business,
    financials: needFinance ? filing?.financials ?? null : null,
    reportableSegments: filing?.segmentSource ?? undefined,
    notices: [
      needFinance ? filing?.notice : null,
      officialUrl && !web?.business ? '指定の公式サイトでは会社情報を確認できませんでした。' : null,
      needBusiness && !business ? '公開資料から対象企業の事業内容を確認できませんでした。' : null,
      needSegments && !filing?.segmentSource ? '報告セグメントの名称を確認できませんでした。' : null,
      filing?.segmentSource && !filing.inputs?.segmentActuals?.some(({ rows }) => rows.length) ? '照合できた報告セグメントの名称を入力します。事業別の数値は確認できませんでした。' : null,
    ].filter(Boolean).slice(0, 4),
  });
  if (!parsed.success) return undefined;
  const inputs = stage1InputsSchema.safeParse({
    ...filing?.inputs,
    pl: needFinance ? filing?.inputs?.pl : undefined,
    bs: needFinance ? filing?.inputs?.bs : undefined,
    industry: filing?.inputs?.industry ?? web?.inputs.industry,
    location: filing?.inputs?.location ?? web?.inputs.location,
    employees: filing?.inputs?.employees ?? web?.inputs.employees,
  });
  return { evidence: parsed.data, stage1Inputs: inputs.success ? inputs.data : undefined };
}
