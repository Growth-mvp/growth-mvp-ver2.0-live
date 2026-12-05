import { changesFor } from './stage4Client';
import type { PlanDocRecord } from '@/lib/stage4/plan/planDocumentStore';

const record = {
  aiDraft: { plan: { section2: { actions: [{
    order: 1, title: '配送ルートの見直し', dueYm: '2027-03', ownerRole: '配送担当',
    mechanism: { stateChange: '現在のルートを集計する' }, deliverable: '集計表', exitCondition: '集計表が完成している',
  }] } } },
  userEdits: {},
} as unknown as PlanDocRecord;

describe('STAGE4 施策詳細の入力案', () => {
  it.each([
    [{ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'owner', value: '物流部の担当者' }, 'action:1:owner', '配送担当'],
    [{ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'content', value: '曜日別に便を組み替える' }, 'action:1:content', '現在のルートを集計する'],
    [{ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'deliverable', value: '配送ルート比較表' }, 'action:1:deliverable', '集計表'],
    [{ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'exit', value: 'コストが基準内と確認できる' }, 'action:1:exit', '集計表が完成している'],
  ] as const)('対象項目だけを変更する：%s', (intent, itemId, before) => {
    expect(changesFor(intent as never, record, new Date('2026-12-05T00:00:00Z'))).toMatchObject({
      changes: [{ itemId, before, after: intent.value }],
      edits: { [itemId]: intent.value },
    });
  });

  it('対象が曖昧なときは、変更しようとしている項目について聞き返す', () => {
    const multi = {
      ...record,
      aiDraft: { plan: { section2: { actions: [
        { order: 1, title: '配送ルートの見直し', ownerRole: '配送担当' },
        { order: 2, title: '配送ルールの見直し', ownerRole: '営業担当' },
      ] } } },
    } as unknown as PlanDocRecord;
    expect(changesFor({ kind: 'action-field', actionHint: '配送見直し', field: 'owner', value: '物流担当' }, multi, new Date()))
      .toMatchObject({ message: 'どの実施事項の担当か教えてください：1. 配送ルートの見直し、2. 配送ルールの見直し' });
  });
});
