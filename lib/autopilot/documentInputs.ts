import { PL_KEYS, BS_KEYS } from '@/lib/autofill/filingCandidates';
import type { PublicCandidate } from '@/lib/autofill/publicCandidate';
import { stage1InputsSchema, type Snapshot } from './schema';

export function documentInputs(snapshot: Snapshot, candidate: PublicCandidate): Snapshot {
  const { profileExtra, finance, segments } = candidate;
  const business = profileExtra.businessContent;
  const segmentPL = segments?.items ?? [];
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
      summary: info?.summary,
      mainProductsServices: info?.mainProductsServices,
      keyCustomers: info?.keyCustomers,
      expansionScope: info?.expansionScope,
      rows: years.map((year) => {
        const income = pl.find((entry) => entry.year === year);
        const { sales, ...fields } = income ?? {};
        return { ...fields, ...bs.find((entry) => entry.year === year), year, revenue: sales };
      }),
    };
  });
  const inputs = stage1InputsSchema.parse({
    policy: candidate.policy,
    location: profileExtra.location?.value.slice(0, 180),
    industry: profileExtra.industry?.value,
    employees: profileExtra.employees?.value,
    fiscalYearEnd: candidate.profile.fields.fiscalYearEnd?.value,
    pl: finance
      .slice(-5)
      .map((row) => ({ year: row.year, ...Object.fromEntries(PL_KEYS.map((k) => [k, row[k]?.value])) })),
    bs: finance
      .slice(-5)
      .map((row) => ({ year: row.year, ...Object.fromEntries(BS_KEYS.map((k) => [k, row[k]?.value])) })),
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
        business?.source.source === 'DOCUMENT'
          ? {
              text: business.value.slice(0, 2400),
              source: { kind: 'DOCUMENT', fileName: business.source.fileName.slice(0, 180) },
            }
          : null,
      notices: [],
    },
  };
}
