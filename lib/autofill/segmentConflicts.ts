import { segmentNameKey } from '@/lib/autopilot/reportableSegments';
import { FINANCE_LABEL, type FinanceKey } from './filingCandidates';

export type SegmentConflict = {
  name: string;
  year: number;
  field: FinanceKey;
  amounts: [number, number];
  refs?: [string, string];
};

export const segmentCellKey = (name: string, year: number, field: FinanceKey) =>
  JSON.stringify([segmentNameKey(name), year, field]);

export function segmentConflictMessage({ name, year, field, amounts, refs }: SegmentConflict) {
  const sources = refs ? `（${refs.join(' / ')}）` : '';
  return `要確認　${name} ${year}年 ${FINANCE_LABEL[field]} ${amounts[0]}円 / ${amounts[1]}円${sources}。原資料を確認するまで反映を保留します。`;
}
