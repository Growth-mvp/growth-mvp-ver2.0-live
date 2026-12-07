import { changesFor, pickProject } from './stage4Client';
import type { PlanDocRecord } from '@/lib/stage4/plan/planDocumentStore';

describe('STAGE4 AI施策の特定', () => {
  const projects = [
    { departmentName: '営業', projectId: 'sales-1', title: '顧客開拓' },
    { departmentName: '製造', projectId: 'factory-1', title: '顧客開拓' },
  ];

  it('画面の選択IDを、同名施策のURLコンテキストより優先する', () => {
    expect(pickProject('計画を見せて', projects, 'factory-1', '顧客開拓')).toBe(projects[1]);
    expect(pickProject('顧客開拓の目標を変えて', projects, 'factory-1', '顧客開拓')).toBe(projects[1]);
  });

  it('同名施策はIDも指示の明示名もなければ選ばない', () => {
    expect(pickProject('計画を見せて', projects, null, '顧客開拓')).toBeNull();
  });

  it('指示で一意に名前が指定された施策を選ぶ', () => {
    expect(pickProject('顧客開拓の計画を見せて', projects, null, null)).toBeNull();
    expect(pickProject('採用計画を見せて', [...projects, { departmentName: '人事', projectId: 'hr-1', title: '採用計画' }], null, null)?.projectId).toBe('hr-1');
  });
});

const record = {
  aiDraft: { plan: {
    section2: { actions: [{
    order: 1, title: '配送ルートの見直し', dueYm: '2027-03', ownerRole: '配送担当',
    mechanism: { stateChange: '現在のルートを集計する' }, deliverable: '集計表', exitCondition: '集計表が完成している',
    }] },
    section3: { kpis: [
      { key: 'renewal', label: '顧客継続率', target: 20, unit: '%' },
      { key: 'orders', label: '月間受注数', target: 100, unit: '件', due: '2027-03', owner: '営業部' },
    ] },
  } },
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

  it('KPIの目標値と単位を、対象KPIだけ変更する案にする', () => {
    expect(changesFor({ kind: 'kpi-target', kpiHint: '顧客継続率', target: '25％' }, record, new Date()))
      .toEqual({
        changes: [{ itemId: 'kpi:renewal:target', label: 'KPI「顧客継続率」の目標値', before: '20%', after: '25%' }],
        edits: { 'kpi:renewal:target': 25 },
      });
  });

  it('KPIが曖昧な場合は保存案を作らない', () => {
    const multi = {
      ...record,
      aiDraft: { plan: { ...((record.aiDraft as { plan: object }).plan), section3: { kpis: [
        { key: 'renewal', label: '顧客継続率', target: 20, unit: '%' },
        { key: 'renewal2', label: '顧客継続率改善率', target: 10, unit: '%' },
      ] } } },
    } as unknown as PlanDocRecord;
    expect(changesFor({ kind: 'kpi-target', kpiHint: '顧客継続率', target: '25%' }, multi, new Date()))
      .toMatchObject({ message: 'どのKPIの目標値か教えてください：1. 顧客継続率、2. 顧客継続率改善率' });
  });

  it('名前を指定したKPIの判定時期と担当だけを変更する', () => {
    expect(changesFor({ kind: 'kpi-field', kpiHint: '月間受注数', field: 'due', value: '来年4月末' }, record, new Date('2026-12-05T00:00:00Z')))
      .toEqual({ changes: [{ itemId: 'kpi:orders:due', label: 'KPI「月間受注数」の判定時期', before: '2027-03', after: '2027-04' }], edits: { 'kpi:orders:due': '2027-04' } });
    expect(changesFor({ kind: 'kpi-field', kpiHint: '月間受注数', field: 'owner', value: '営業企画部' }, record, new Date()))
      .toEqual({ changes: [{ itemId: 'kpi:orders:owner', label: 'KPI「月間受注数」の担当', before: '営業部', after: '営業企画部' }], edits: { 'kpi:orders:owner': '営業企画部' } });
  });
});
