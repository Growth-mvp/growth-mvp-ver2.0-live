import { profileCandidateValue } from '@/lib/autofill/filingCandidates';
import 'server-only';
import { collectSite } from '@/lib/autofill/officialSite';
import { documentInputs } from './documentInputs';
import { fillDetails, mergePolicy } from '@/lib/autofill/management';
import OpenAI from 'openai';
import { getCodeListIndex } from '@/lib/autofill/edinetCodeList';
import { listAnnualDocsForDate } from '@/lib/autofill/edinetDocuments';
import { findAnnualReportForPeriod, normalizeCompanyName, recentPeriodEnds } from '@/lib/autofill/edinetIdentify';
import { loadAnnual } from '@/lib/autofill/loadAnnual';
import { segmentNameKey } from './reportableSegments';
import { segmentConflictMessage } from '@/lib/autofill/segmentConflicts';
import { combineDisclosures } from '@/lib/autofill/filingDetails';
import { mapEdinetIndustry } from '@/lib/autofill/industryMap';

import { buildWebProfileCandidate } from '@/lib/autofill/publicCandidate';
import { searchPublicCompanyProfile } from '@/lib/autofill/publicSearch';
import { publicDataSchema, stage1InputsSchema, type PublicData, type Snapshot, type Stage1Inputs } from './schema';

const SOURCE_BUDGET_MS = 25_000;
const UNAVAILABLE = 'EDINETから照合済みの財務実績を取得できませんでした。';

async function edinetData(companyName: string, needSegments: boolean, needBusiness: boolean, signal: AbortSignal) {
  const none = {
    business: null,
    financials: null,
    inputs: undefined,
    segmentSource: null,
    disclosedSegments: [] as ReturnType<typeof combineDisclosures>,
    disclosureYear: undefined as number | undefined,
  };
  const apiKey = process.env.EDINET_API_KEY;
  if (!apiKey) return { ...none, notice: 'EDINET APIが未設定のため、公開財務を取得できませんでした。' };
  const fetchBounded: typeof fetch = (input, init) => fetch(input, { ...init, signal, cache: 'no-store' });
  const index = await getCodeListIndex({ fetchImpl: fetchBounded });
  const exact = index
    .search({ name: companyName })
    .filter((entry) => normalizeCompanyName(entry.name) === normalizeCompanyName(companyName));
  const filer = exact.length === 1 ? exact[0] : null;
  if (!filer?.fiscalYearEndMonth) return { ...none, notice: UNAVAILABLE };

  const periods = recentPeriodEnds({ month: filer.fiscalYearEndMonth, day: filer.fiscalYearEndDay });
  async function obtain(periodEnd: string, index: number) {
    const report = await findAnnualReportForPeriod(
      { edinetCode: filer!.edinetCode, periodEnd },
      {
        listDocs: async (day) => {
          signal.throwIfAborted();
          const docs = await listAnnualDocsForDate(day, apiKey!, fetchBounded);
          return docs.filter((d) => !d.withdrawn);
        },
      },
    );
    if (report.status !== 'FOUND') return null;
    const doc = report.amendments[0] ?? report.annual;
    if (doc.edinetCode !== filer!.edinetCode) return null;
    const loaded = await loadAnnual(doc, periodEnd, apiKey!, signal, needSegments || (!index && needBusiness));
    return { ...loaded, source: { kind: 'EDINET' as const, docId: doc.docId, periodEnd } };
  }
  const reports = (await Promise.all(periods.map((p, i) => obtain(p, i).catch(() => null)))).filter((r) => r !== null);
  if (!reports.length) return { ...none, notice: UNAVAILABLE };
  const { source, facts, policy } = reports[0];
  const year = Number(source.periodEnd.slice(0, 4));
  function mergeRows(key: 'pl' | 'bs') {
    const map = new Map<number, (typeof facts.pl)[number]>();
    for (const report of reports) {
      if (
        !(report.facts.consolidationConfirmed || report.facts.standalone) ||
        !!report.facts.standalone !== !!facts.standalone
      )
        continue;
      for (const row of report.facts[key]) {
        if (row.year > year || row.year <= year - 5) continue;
        map.set(row.year, { ...row, ...map.get(row.year) });
      }
    }
    return [...map.values()].sort((a, b) => a.year - b.year);
  }
  const actuals =
    facts?.consolidationConfirmed || facts?.standalone
      ? facts.pl
          .filter(({ revenue, operatingIncome }) => revenue !== undefined || operatingIncome !== undefined)
          .map(({ year, revenue, operatingIncome }) => ({
            year,
            revenueMJPY: revenue === undefined ? null : revenue / 1_000_000,
            operatingIncomeMJPY: operatingIncome === undefined ? null : operatingIncome / 1_000_000,
          }))
          .sort((a, b) => b.year - a.year)
          .slice(0, 5)
      : [];
  const segmentActuals = needSegments
    ? combineDisclosures(
        reports.map((r) => r.disclosures),
        year,
      )
    : [];
  const names = segmentActuals.map((s) => s.name);
  const text = facts?.businessText
    ?.replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1600);
  const industry = mapEdinetIndustry(filer.industryName);
  const inputs: Stage1Inputs = {
    ticker: filer.secCode ?? undefined,
    isListed: filer.listed ? true : undefined,
    fiscalYearEnd: String(filer.fiscalYearEndMonth),
    industry: industry.status === 'MAPPED' ? industry.value : undefined,
    location: (facts?.address ?? filer.address).trim().slice(0, 180) || undefined,
    employees:
      facts?.employees && Number.isSafeInteger(facts.employees) && facts.employees > 0 ? facts.employees : undefined,
    segmentNames: names,
    segmentActuals,
    pl: mergeRows('pl'),
    bs: mergeRows('bs'),
    policy,
  };
  return {
    inputs,
    business: text ? { text, source } : null,
    financials: actuals.length ? { source, actuals } : null,
    segmentSource: names.length ? { source, names } : null,
    notice: actuals.length ? null : UNAVAILABLE,
    disclosedSegments: segmentActuals,
    disclosureYear: year,
  };
}

async function webProfile(
  companyName: string,
  signal: AbortSignal,
  officialUrl?: string,
): Promise<{ business: PublicData['business']; inputs: Stage1Inputs } | null> {
  async function viaSite(url: string) {
    const site = await collectSite(companyName, url, signal).catch(() => null);
    if (!site) return null;
    if (site.segments) site.segments.items = site.segments.items.filter((i) => !i.proposed);
    const inputs = documentInputs({ companyName } as Snapshot, site).stage1Inputs!;
    const text = site.profileExtra.businessContent?.value;
    return { inputs, business: text ? { text: text.slice(0, 1600), source: { kind: 'WEB' as const, url } } : null };
  }
  if (officialUrl) {
    const site = await viaSite(officialUrl);
    if (site) return site;
  }
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const result = await searchPublicCompanyProfile(
    new OpenAI({ apiKey: key }),
    companyName,
    undefined,
    undefined,
    officialUrl,
  );
  if (result.status !== 'completed') return null;
  const found = buildWebProfileCandidate({ query: companyName, facts: result.facts, confirmedOn: result.confirmedOn });
  if (found.status !== 'FOUND') return null;
  const source = found.candidate.profile.fields.companyName?.source;
  if (!officialUrl && source?.source === 'WEB') {
    const site = await viaSite(source.url);
    if (site) return site;
  }
  const { candidate } = found;
  const { businessContent } = candidate.profileExtra;
  if (businessContent?.source.source !== 'WEB' || !businessContent.source.url.startsWith('https://') || !profileCandidateValue(candidate, 'businessContent')) return null;
  return {
    business: { text: ('【AI要約】' + businessContent.value).slice(0, 1600), source: { kind: 'WEB', url: businessContent.source.url } },
    inputs: {
      industry: profileCandidateValue(candidate, 'industry') as string | undefined,
      location: (profileCandidateValue(candidate, 'location') as string | undefined)?.trim().slice(0, 180),
      employees: profileCandidateValue(candidate, 'employees') as number | undefined,
    },
  };
}

export async function collectPublicData(
  snapshot: Snapshot,
  requestSignal: AbortSignal,
  officialUrl?: string,
): Promise<{ evidence: PublicData; stage1Inputs?: Stage1Inputs } | undefined> {
  const needBusiness = !snapshot.business;
  const needFinance = snapshot.needsFinanceData ?? !snapshot.actuals.length;
  const needSegments = snapshot.needsSegmentData ?? !snapshot.segments.length;
  if (!needBusiness && !needFinance && !needSegments && !snapshot.needsPolicy && !officialUrl) return undefined;

  const lookupSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(SOURCE_BUDGET_MS)]);
  const [filing, web] = await Promise.all([
    needBusiness || needFinance || needSegments
      ? edinetData(snapshot.companyName, needSegments, needBusiness, lookupSignal).catch(() => ({
          business: null,
          financials: null,
          inputs: undefined,
          segmentSource: null,
          notice: UNAVAILABLE,
          disclosedSegments: [],
          disclosureYear: undefined,
        }))
      : Promise.resolve(null),
    needBusiness || snapshot.needsPolicy || officialUrl
      ? webProfile(snapshot.companyName, lookupSignal, officialUrl).catch(() => null)
      : Promise.resolve(null),
  ]);
  requestSignal.throwIfAborted();
  const business =
    (officialUrl ? web?.business : undefined) ?? (needBusiness ? (filing?.business ?? web?.business ?? null) : null);
  const webSegments = web?.inputs.segmentActuals ?? [];
  const filingSegments = filing?.disclosedSegments ?? [];
  const fiscalYear = filing?.disclosureYear;
  const matchedWebSegments = filingSegments.length
    ? webSegments.filter((s) => filingSegments.some((f) => segmentNameKey(f.name) === segmentNameKey(s.name)))
    : webSegments;
  const segmentRows = fiscalYear
    ? combineDisclosures([filingSegments, matchedWebSegments], fiscalYear)
    : matchedWebSegments;
  const segmentNotices = fiscalYear
    ? (segmentRows as ReturnType<typeof combineDisclosures>).flatMap((s) =>
        (s.conflicts ?? []).map(segmentConflictMessage),
      )
    : [];
  const detailedSegments = segmentRows.map((segment) =>
    fillDetails(
      segment,
      webSegments.find((s) => segmentNameKey(s.name) === segmentNameKey(segment.name)),
    ),
  );
  const parsed = publicDataSchema.safeParse({
    companyName: snapshot.companyName,
    business,
    financials: needFinance ? (filing?.financials ?? null) : null,
    reportableSegments: filing?.segmentSource ?? undefined,
    notices: [
      ...segmentNotices,
      needFinance ? filing?.notice : null,
      officialUrl && !web?.business ? '指定の公式サイトでは会社情報を確認できませんでした。' : null,
      needBusiness && !business ? '公開資料から対象企業の事業内容を確認できませんでした。' : null,
      needSegments && !filing?.segmentSource ? '報告セグメントの名称を確認できませんでした。' : null,
      filing?.segmentSource && !filing.inputs?.segmentActuals?.some(({ rows }) => rows.length)
        ? '照合できた報告セグメントの名称を入力します。事業別の数値は確認できませんでした。'
        : null,
    ]
      .filter(Boolean)
      .slice(0, 4)
      .map((notice) => notice!.slice(0, 180)),
  });
  if (!parsed.success) return undefined;
  const inputs = stage1InputsSchema.safeParse({
    ...filing?.inputs,
    policy: mergePolicy(web?.inputs.policy, filing?.inputs?.policy),
    segmentNames: filing?.inputs?.segmentNames?.length ? filing.inputs.segmentNames : web?.inputs.segmentNames,
    segmentActuals: detailedSegments,
    pl: needFinance ? (filing?.inputs?.pl ?? web?.inputs.pl) : undefined,
    bs: needFinance ? (filing?.inputs?.bs ?? web?.inputs.bs) : undefined,
    industry: filing?.inputs?.industry ?? web?.inputs.industry,
    location: filing?.inputs?.location ?? web?.inputs.location,
    employees: filing?.inputs?.employees ?? web?.inputs.employees,
  });
  return { evidence: parsed.data, stage1Inputs: inputs.success ? inputs.data : undefined };
}
