import type { PublicCandidate } from '@/lib/autofill/publicCandidate';
import { stage1InputsSchema, type Snapshot } from './schema';

export function documentInputs(snapshot: Snapshot, candidate: PublicCandidate): Snapshot {
  const { profileExtra, finance, segments } = candidate;
  const business = profileExtra.businessContent;
  const segmentPL = segments?.items ?? [];
  const names = [...new Set([...segmentPL.map(({ name }) => name), ...(candidate.segmentBS ?? []).map(({ name }) => name)])];
  const segmentActuals = names.map((name) => {
    const pl = segmentPL.find((entry) => entry.name === name)?.byYear ?? [];
    const bs = candidate.segmentBS?.find((entry) => entry.name === name)?.byYear ?? [];
    const years = [...new Set([...pl, ...bs].map(({ year }) => year))].sort((a, b) => a - b).slice(-2);
    return { name, rows: years.map((year) => {
      const income = pl.find((entry) => entry.year === year);
      return { year, revenue: income?.sales, operatingIncome: income?.operatingIncome, totalAssets: bs.find((entry) => entry.year === year)?.totalAssets };
    }) };
  });
  const inputs = stage1InputsSchema.parse({
    location: profileExtra.location?.value.slice(0, 180),
    industry: profileExtra.industry?.value,
    employees: profileExtra.employees?.value,
    fiscalYearEnd: candidate.profile.fields.fiscalYearEnd?.value,
    pl: finance.slice(-5).map(({ year, revenue, operatingIncome, netIncome }) => ({
      year, revenue: revenue?.value, operatingIncome: operatingIncome?.value, netIncome: netIncome?.value,
    })),
    bs: finance.slice(-5).map(({ year, totalAssets, netAssets }) => ({ year, totalAssets: totalAssets?.value, netAssets: netAssets?.value })),
    segmentNames: names.length ? names : undefined,
    segmentActuals,
  });
  return {
    ...snapshot,
    stage1Inputs: inputs,
    publicData: {
      companyName: snapshot.companyName,
      financials: null,
      business: business?.source.source === 'DOCUMENT'
        ? { text: business.value.slice(0, 2400), source: { kind: 'DOCUMENT', fileName: business.source.fileName.slice(0, 180) } }
        : null,
      notices: [],
    },
  };
}
