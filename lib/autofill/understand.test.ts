import { resolveModelCell, type Excerpt } from './understand';
import { buildDocumentCandidate } from './publicCandidate';
import type { Stage1ImportCandidate } from '@/types/strategy';

const cell = {
  excerpt: 0,
  kind: 'companyPL',
  year: 2026,
  field: 'operatingIncome',
  raw: -307,
  label: '営業利益',
  unit: '百万円',
  scope: '連結',
  actual: true,
} as const;
const reference: Stage1ImportCandidate = {
  kind: 'companyPL',
  year: 2026,
  sheetUnit: '百万円',
  checked: true,
  confidence: 0.5,
  scope: 'CONSOLIDATED',
  fields: { operatingIncome: -307 },
  sourceRef: 'PDF:P1 L2 C1',
};
const page: Excerpt = { ref: '決算短信 P1', text: '', companyConfirmed: true, verifiedCells: [reference] };
const read = (review: Stage1ImportCandidate[], auto: boolean) =>
  buildDocumentCandidate({
    candidates: [],
    profiles: [{ companyName: { value: '試験会社', where: '資料表紙' } }],
    fetchedAt: '2026-05-01',
    autoPilotCompany: auto ? '試験会社' : undefined,
    understanding: { items: [], policy: { entries: [], targets: [] }, review },
  });

test('同じページの独立した表から照合した赤字をconfidence 0.3でも円換算して自動反映できる', () => {
  const checked = resolveModelCell(cell, page);
  expect(checked).toMatchObject({
    checked: true,
    confidence: 0.3,
    requiresSourceReview: false,
    sourceRef: '決算短信 P1 PDF:P1 L2 C1',
  });
  const result = read([checked], true);
  expect(result).toMatchObject({
    status: 'FOUND',
    candidate: { finance: [{ operatingIncome: { value: -307000000 } }] },
  });
});

test('画像単独・違う年・異なる符号・企業不明の場合には自動反映しない', () => {
  const uncertain = [
    resolveModelCell(cell, { ...page, verifiedCells: [] }),
    resolveModelCell({ ...cell, year: 2025 }, page),
    resolveModelCell({ ...cell, raw: 307 }, page),
    resolveModelCell(cell, { ...page, companyConfirmed: false }),
  ];
  for (const candidate of uncertain) {
    expect(read([candidate], true)).toMatchObject({ status: 'FOUND', candidate: { finance: [] } });
  }
  expect(read([uncertain[0]], false)).toMatchObject({
    status: 'FOUND',
    candidate: {
      finance: [{ operatingIncome: { value: -307000000 } }],
      evidence: {
        '["companyPL",null,2026,"operatingIncome"]': { requiresSourceReview: true, raw: -307, unit: '百万円' },
      },
    },
  });
});
