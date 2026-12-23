import { buildDocumentCandidate } from '@/lib/autofill/publicCandidate';
import type { Stage1ImportCandidate } from '@/types/strategy';
import { documentInputs } from './documentInputs';
import type { Snapshot } from './schema';

const snapshot = { companyName: '株式会社サンプル' } as Snapshot;
const profiles = [{ companyName: { value: snapshot.companyName, where: '会社案内.pdf' }, businessContent: { value: '産業機械の製造', where: '会社案内.pdf' } }];
const candidates: Stage1ImportCandidate[] = [
  { kind: 'companyPL', year: 2025, fields: { revenue: 900, operatingIncome: 20 }, fieldUnits: { revenue: '百万円' }, confidence: 1 },
  { kind: 'segmentPL', segmentName: '産業機械', year: 2025, fields: { revenue: 900, operatingIncome: 30 }, sheetUnit: '百万円', confidence: 1 },
  { kind: 'segmentBS', segmentName: '産業機械', year: 2025, fields: { totalAssets: 500 }, sheetUnit: '百万円', confidence: 1 },
];

test('資料から確認できたPL・事業別総資産・会社概要を入力候補にし、単位不明の金額を除く', () => {
  const result = buildDocumentCandidate({ candidates, profiles, fetchedAt: '2026-12-22', autoPilotCompany: snapshot.companyName });
  if (result.status !== 'FOUND') throw new Error(result.message);
  const imported = documentInputs(snapshot, result.candidate);
  expect(imported.stage1Inputs?.pl?.[0]).toMatchObject({ year: 2025, revenue: 900_000_000 });
  expect(imported.stage1Inputs?.pl?.[0].operatingIncome).toBeUndefined();
  expect(imported.stage1Inputs?.segmentActuals?.[0].rows).toEqual([
    { year: 2025, revenue: 900_000_000, operatingIncome: 30_000_000, totalAssets: 500_000_000 },
  ]);
  expect(imported.publicData?.business?.source).toEqual({ kind: 'DOCUMENT', fileName: '会社案内.pdf' });
});

test('資料に別会社の会社名が記載されている場合は入力候補にしない', () => {
  const result = buildDocumentCandidate({ candidates, profiles, fetchedAt: '2026-12-22', autoPilotCompany: '株式会社別会社' });
  expect(result.status).toBe('NOT_CONFIRMED');
});
