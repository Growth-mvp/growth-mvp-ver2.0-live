import { parseStage4Intent } from './stage4';
import { changesFor } from './stage4Client';
import type { PlanDocRecord } from '@/lib/stage4/plan/planDocumentStore';
it('未確認の財務項目だけに金額変更案を作る', () => {
  const intent = parseStage4Intent('財務効果項目「年間売上増」の金額を100万円に変更して')!;
  expect(intent).toEqual({ kind: 'finance-amount', label: '年間売上増', amountYen: 1000000 });
  if (intent.kind !== 'finance-amount') throw new Error('intent');
  const record = { aiDraft: { plan: { section4: { financeItems: [{ key: 'f1', label: '年間売上増' }] } } }, userEdits: {} } as unknown as PlanDocRecord;
  expect(changesFor(intent, record, new Date())).toMatchObject({ edits: { 'finance:f1:amountYen': 1000000 } });
  expect(changesFor(intent, { ...record, userEdits: { 'finance:f1:confirmed': true } }, new Date())).toHaveProperty('message');
  expect(changesFor({ ...intent, label: '不明' }, record, new Date())).toHaveProperty('message');
  expect(parseStage4Intent('財務効果項目「年間売上増」の金額を100万円にしたい')).toBeNull();
});
