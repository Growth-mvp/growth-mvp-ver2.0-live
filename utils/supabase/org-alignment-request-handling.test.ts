import {
  employeeStatusLabel,
  hasUnreadReply,
  isRequestBucket,
  isRequestStatus,
  statusesForBucket,
} from './org-alignment-request-handling';

describe('個別依頼の絞り込み', () => {
  it('未対応・対応中・完了を、保留とすり合わせ予定を含めて分ける', () => {
    expect(statusesForBucket('unhandled')).toEqual(['pending']);
    expect(statusesForBucket('in_progress')).toEqual(['reviewing', 'scheduled', 'on_hold']);
    expect(statusesForBucket('done')).toEqual(['resolved']);
  });

  it('すべては全ての状態を含む', () => {
    expect([...statusesForBucket('all')].sort()).toEqual(['on_hold', 'pending', 'resolved', 'reviewing', 'scheduled']);
  });

  it('知らない絞り込みと状態を受け付けない', () => {
    expect(isRequestBucket('unknown')).toBe(false);
    expect(isRequestBucket('done')).toBe(true);
    expect(isRequestStatus('closed')).toBe(false);
    expect(isRequestStatus('reviewing')).toBe(true);
  });
});

describe('社員に見せる状態', () => {
  it('受付済み・対応中・完了のいずれかで表す', () => {
    expect(employeeStatusLabel('pending')).toBe('受付済み');
    expect(employeeStatusLabel('reviewing')).toBe('対応中');
    expect(employeeStatusLabel('scheduled')).toBe('対応中');
    expect(employeeStatusLabel('on_hold')).toBe('対応中');
    expect(employeeStatusLabel('resolved')).toBe('完了');
  });
});

describe('返答の未読判定', () => {
  it('管理者の返答がなければ未読ではない', () => {
    expect(hasUnreadReply(null, null)).toBe(false);
    expect(hasUnreadReply(null, '2026-12-04T01:00:00Z')).toBe(false);
  });

  it('既読がなければ、返答があれば未読', () => {
    expect(hasUnreadReply('2026-12-04T01:00:00Z', null)).toBe(true);
  });

  it('既読の後の返答だけを未読とする', () => {
    expect(hasUnreadReply('2026-12-04T01:00:00Z', '2026-12-04T02:00:00Z')).toBe(false);
    expect(hasUnreadReply('2026-12-04T03:00:00Z', '2026-12-04T02:00:00Z')).toBe(true);
  });
});
