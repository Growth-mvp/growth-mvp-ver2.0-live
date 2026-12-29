import {
  canViewMeeting,
  financeActualUpdates,
  krActualUpdates,
  latestUpdatesPerProject,
  meetingSummary,
  type RecentProjectUpdate,
} from './recentProjectUpdates';

const REF = { departmentId: 'd1', departmentName: '営業部', projectId: 'p1', projectTitle: '新規開拓' };
const NOW = Date.parse('2026-12-29T12:00:00Z');
const SINCE = NOW - 7 * 24 * 60 * 60 * 1000;

function item(overrides: Partial<RecentProjectUpdate>): RecentProjectUpdate {
  return {
    ...REF,
    okrId: null,
    latestUpdateAt: '2026-12-28T00:00:00.000Z',
    latestUpdateType: 'progress',
    latestSummary: null,
    ...overrides,
  };
}

describe('latestUpdatesPerProject', () => {
  it('同一プロジェクトは種別に関係なく最新の更新1件にまとめる', () => {
    const result = latestUpdatesPerProject([
      item({ latestUpdateAt: '2026-12-25T00:00:00.000Z', latestUpdateType: 'progress' }),
      item({ latestUpdateAt: '2026-12-28T00:00:00.000Z', latestUpdateType: 'minutes' }),
      item({ latestUpdateAt: '2026-12-27T00:00:00.000Z', latestUpdateType: 'finance' }),
    ], 4);
    expect(result).toHaveLength(1);
    expect(result[0].latestUpdateType).toBe('minutes');
  });

  it('タイムゾーン表記が違っても時刻で比較する', () => {
    const result = latestUpdatesPerProject([
      item({ latestUpdateAt: '2026-12-28T10:00:00+00:00', latestUpdateType: 'progress' }),
      item({ latestUpdateAt: '2026-12-28T11:00:00Z', latestUpdateType: 'kpi' }),
    ], 4);
    expect(result[0].latestUpdateType).toBe('kpi');
  });

  it('異なるプロジェクトは別々に残し、新しい順に上限件数まで返す', () => {
    const items = [1, 2, 3, 4, 5].map((n) => item({
      projectId: `p${n}`,
      latestUpdateAt: `2026-12-2${n}T00:00:00.000Z`,
    }));
    const result = latestUpdatesPerProject(items, 4);
    expect(result.map((r) => r.projectId)).toEqual(['p5', 'p4', 'p3', 'p2']);
  });
});

describe('canViewMeeting：議事録の閲覧権限', () => {
  it('管理できる利用者は、参加者でなくても閲覧できる', () => {
    expect(canViewMeeting({ userId: 'm', canManage: true, participantIds: ['x'] })).toBe(true);
  });

  it('参加者は閲覧できる', () => {
    expect(canViewMeeting({ userId: 'u', canManage: false, participantIds: ['u', 'x'] })).toBe(true);
  });

  it('管理者でも参加者でもない一般社員は閲覧できない', () => {
    expect(canViewMeeting({ userId: 'u', canManage: false, participantIds: ['x'] })).toBe(false);
    expect(canViewMeeting({ userId: 'u', canManage: false, participantIds: [] })).toBe(false);
  });
});

describe('meetingSummary', () => {
  it('決定事項を優先し、空白を詰めて返す', () => {
    expect(meetingSummary({ progress: '進捗', decisions: '  価格を\n 改定する ', nextActions: '' })).toBe('価格を 改定する');
  });

  it('決定事項が空なら進捗、次の一手の順に使う', () => {
    expect(meetingSummary({ progress: '', decisions: '', nextActions: '提案書を作る' })).toBe('提案書を作る');
  });

  it('本文がなければnullを返す', () => {
    expect(meetingSummary({ progress: ' ', decisions: '', nextActions: '' })).toBeNull();
    expect(meetingSummary(null)).toBeNull();
  });
});

describe('financeActualUpdates / krActualUpdates：7日以内の実績だけを取る', () => {
  it('財務実績は登録日時が期間内のものだけ、okrIdなしの更新として返す', () => {
    const result = financeActualUpdates(REF, [
      { itemKey: 'a', ym: '2026-12', amountYen: 100, recordedAt: new Date(NOW - 1000).toISOString(), createdAt: '' },
      { itemKey: 'a', ym: '2026-11', amountYen: 100, recordedAt: new Date(SINCE - 1000).toISOString(), createdAt: '' },
    ], SINCE);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ latestUpdateType: 'finance', okrId: null, latestSummary: '2026-12 の財務実績' });
  });

  it('KR実績は実績の登録日時が期間内のKRだけを返す', () => {
    const recent = new Date(NOW - 1000).toISOString();
    const old = new Date(SINCE - 1000).toISOString();
    const result = krActualUpdates(REF, [
      { id: 'k1', label: '新規商談数', actual: { value: 12, asOf: '2026-12', recordedAt: recent } },
      { id: 'k2', label: '受注率', actual: { value: 0.3, asOf: '2026-11', recordedAt: old } },
      { id: 'k3', label: '未入力' },
    ] as never, SINCE);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ latestUpdateType: 'kpi', latestSummary: '新規商談数：12' });
  });
});
