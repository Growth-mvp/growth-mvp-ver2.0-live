import 'server-only';
import OpenAI from 'openai';
import { getCodeListIndex } from '@/lib/autofill/edinetCodeList';
import { downloadEdinetCsvZip, listAnnualDocsForDate } from '@/lib/autofill/edinetDocuments';
import { findAnnualReportForPeriod, normalizeCompanyName, recentPeriodEnds } from '@/lib/autofill/edinetIdentify';
import { decodeEdinetText, parseEdinetCsv, readZipEntries } from '@/lib/autofill/edinetZip';
import { extractFacts } from '@/lib/autofill/xbrlFacts';
import { buildWebProfileCandidate } from '@/lib/autofill/publicCandidate';
import { searchPublicCompanyProfile } from '@/lib/autofill/publicSearch';
import { publicDataSchema, type PublicData, type Snapshot } from './schema';

const SOURCE_BUDGET_MS = 25_000;
const UNAVAILABLE = 'EDINETから照合済みの財務実績を取得できませんでした。';

async function edinetData(companyName: string, signal: AbortSignal) {
  const none = { business: null, financials: null };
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
  const entries = readZipEntries(await downloadEdinetCsvZip(doc.docId, apiKey, fetchBounded));
  const csv = entries.find((entry) => /jpcrp.*asr.*\.csv$/i.test(entry.name))
    ?? entries.find((entry) => entry.name.endsWith('.csv') && entry.name.includes(doc.docId));
  if (!csv) return { ...none, notice: UNAVAILABLE };

  const facts = extractFacts(parseEdinetCsv(decodeEdinetText(csv.data)));
  if (facts.periodEnd !== periodEnd) return { ...none, notice: UNAVAILABLE };
  const source = { kind: 'EDINET' as const, docId: doc.docId, periodEnd };
  const text = facts.businessText?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1600);
  const actuals = facts.consolidationConfirmed ? facts.pl
    .filter(({ revenue, operatingIncome }) => revenue !== undefined || operatingIncome !== undefined)
    .map(({ year, revenue, operatingIncome }) => ({
      year, revenueMJPY: revenue === undefined ? null : revenue / 1_000_000,
      operatingIncomeMJPY: operatingIncome === undefined ? null : operatingIncome / 1_000_000,
    })).sort((a, b) => b.year - a.year).slice(0, 5) : [];
  return {
    business: text ? { text, source } : null,
    financials: actuals.length ? { source, actuals } : null,
    notice: actuals.length ? null : UNAVAILABLE,
  };
}

async function webBusiness(companyName: string): Promise<PublicData['business']> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const result = await searchPublicCompanyProfile(new OpenAI({ apiKey: key }), companyName);
  if (result.status !== 'completed') return null;
  const found = buildWebProfileCandidate({ query: companyName, facts: result.facts, confirmedOn: result.confirmedOn });
  if (found.status !== 'FOUND') return null;
  const field = found.candidate.profileExtra.businessContent;
  if (field?.source.source !== 'WEB' || !field.source.url.startsWith('https://')) return null;
  return { text: field.value.slice(0, 1600), source: { kind: 'WEB', url: field.source.url } };
}

export async function collectPublicData(snapshot: Snapshot, requestSignal: AbortSignal): Promise<PublicData | undefined> {
  const needBusiness = !snapshot.business && !snapshot.segments.length;
  const needFinance = !snapshot.actuals.length;
  if (!needBusiness && !needFinance) return undefined;

  const lookupSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(SOURCE_BUDGET_MS)]);
  const [filing, web] = await Promise.all([
    needFinance ? edinetData(snapshot.companyName, lookupSignal).catch(() => ({
      business: null, financials: null, notice: UNAVAILABLE,
    })) : Promise.resolve(null),
    needBusiness ? webBusiness(snapshot.companyName).catch(() => null) : Promise.resolve(null),
  ]);
  requestSignal.throwIfAborted();
  const business = needBusiness ? filing?.business ?? web : null;
  const parsed = publicDataSchema.safeParse({
    companyName: snapshot.companyName,
    business,
    financials: filing?.financials ?? null,
    notices: [
      filing?.notice,
      needBusiness && !business ? '公開資料から対象企業の事業内容を確認できませんでした。' : null,
    ].filter(Boolean),
  });
  return parsed.success ? parsed.data : undefined;
}
