import { PL_KEYS, BS_KEYS, SEGMENT_BS_KEYS, canApplyFinanceCell, hasFinanceValue, profileCandidateValue } from '@/lib/autofill/filingCandidates';
import type { PublicCandidate } from '@/lib/autofill/publicCandidate';
import { stage1InputsSchema, type Snapshot } from './schema';

export function documentInputs(snapshot: Snapshot, candidate: PublicCandidate): Snapshot {
  if (candidate.requiresCompanyReview) throw new Error('document_company_unconfirmed');
  const { profileExtra, finance, segments } = candidate;
  const business = profileExtra.businessContent;
  const segmentPL = segments?.items.filter((item) => item.name?.trim() && !item.requiresSourceReview) ?? [];
  const names = [
    ...new Set([...segmentPL.map(({ name }) => name), ...(candidate.segmentBS ?? []).map(({ name }) => name)]),
  ];
  const segmentActuals = names.map((name) => {
    const pl = segmentPL.find((entry) => entry.name === name)?.byYear ?? [];
    const bs = candidate.segmentBS?.find((entry) => entry.name === name)?.byYear ?? [];
    const years = [...new Set([...pl, ...bs].map(({ year }) => year))].sort((a, b) => a - b).slice(-5);
    const info = segmentPL.find((entry) => entry.name === name);
    return {
      name,
      summary: info?.summary && info.summaryKind ? '【AI要約】' + info.summary : info?.summary,
      mainProductsServices: info?.mainProductsServices,
      keyCustomers: info?.keyCustomers,
      expansionScope: info?.expansionScope,
      rows: years.map((year) => {
        const income = pl.find((entry) => entry.year === year);
        const balance = bs.find((entry) => entry.year === year);
        const fields = Object.fromEntries([
          ...PL_KEYS.flatMap((k) => {
            const value = income?.[k === 'revenue' ? 'sales' : k];
            return hasFinanceValue(value) && canApplyFinanceCell(candidate, 'segmentPL', name, year, k) ? [[k, value]] : [];
          }),
          ...SEGMENT_BS_KEYS.flatMap((k) => {
            const value = balance?.[k];
            return hasFinanceValue(value) && canApplyFinanceCell(candidate, 'segmentBS', name, year, k) ? [[k, value]] : [];
          }),
        ]);
        return { year, ...fields };
      }),
    };
  });
  const inputs = stage1InputsSchema.parse({
    policy: candidate.policy,
    location: (profileCandidateValue(candidate, 'location') as string | undefined)?.slice(0, 180),
    industry: profileCandidateValue(candidate, 'industry'),
    employees: profileCandidateValue(candidate, 'employees'),
    fiscalYearEnd: profileCandidateValue(candidate, 'fiscalYearEnd'),
    pl: finance
      .slice(-5)
      .map((row) => ({ year: row.year, ...Object.fromEntries(PL_KEYS.map((k) => [k, canApplyFinanceCell(candidate, 'companyPL', null, row.year, k) ? row[k]?.value : undefined])) })),
    bs: finance
      .slice(-5)
      .map((row) => ({ year: row.year, ...Object.fromEntries(BS_KEYS.map((k) => [k, canApplyFinanceCell(candidate, 'companyBS', null, row.year, k) ? row[k]?.value : undefined])) })),
    segmentNames: names.length ? names.slice(0, 24) : undefined,
    segmentActuals: segmentActuals.slice(0, 24),
  });
  return {
    ...snapshot,
    stage1Inputs: inputs,
    publicData: {
      companyName: snapshot.companyName,
      financials: null,
      business:
        business?.source.source === 'DOCUMENT' && profileCandidateValue(candidate, 'businessContent')
          ? {
              text: business.value.slice(0, 2400),
              source: { kind: 'DOCUMENT', fileName: business.source.fileName.slice(0, 180) },
            }
          : null,
      notices: [],
    },
  };
}
