import { assigneeOf, krActualDenial, periodOf, resolveActualYm, stopYmOf } from './krActualPolicy';

const ASSIGNEE = 'u-assignee';
const started = { assigneeUserId: ASSIGNEE, started: true, stopYm: null };

describe('krActualDenial：担当者・開始・中止', () => {
  it('管理職・管理者は、担当でなくても登録できる（開始済みのとき）', () => {
    expect(krActualDenial({ userId: 'u-x', role: 'manager' }, started, '2027-03')).toBeNull();
    expect(krActualDenial({ userId: 'u-x', role: 'admin' }, started, '2027-03')).toBeNull();
  });

  it('一般社員は、担当の施策だけ登録できる', () => {
    expect(krActualDenial({ userId: ASSIGNEE, role: 'member' }, started, '2027-03')).toBeNull();
    expect(krActualDenial({ userId: 'u-other', role: 'member' }, started, '2027-03')).toBe('not-assignee');
  });

  it('担当者が決まっていない施策は、一般社員は登録できない', () => {
    expect(krActualDenial({ userId: 'u-x', role: 'member' }, { ...started, assigneeUserId: null }, '2027-03')).toBe('not-assignee');
  });

  it('開始していない施策は、役割によらず登録できない', () => {
    expect(krActualDenial({ userId: 'u-x', role: 'admin' }, { ...started, started: false }, '2027-03')).toBe('not-started');
    expect(krActualDenial({ userId: ASSIGNEE, role: 'member' }, { ...started, started: false }, '2027-03')).toBe('not-started');
  });

  it('中止月より後は登録できず、中止月そのものは登録できる', () => {
    const stopped = { ...started, stopYm: '2026-12' };
    expect(krActualDenial({ userId: 'u-x', role: 'admin' }, stopped, '2027-01')).toBe('after-stop');
    expect(krActualDenial({ userId: 'u-x', role: 'admin' }, stopped, '2026-12')).toBeNull();
    expect(krActualDenial({ userId: 'u-x', role: 'admin' }, stopped, '2026-11')).toBeNull();
  });

  it('担当でない一般社員は、開始・中止より先に担当で止まる', () => {
    expect(krActualDenial({ userId: 'u-other', role: 'member' }, { assigneeUserId: ASSIGNEE, started: false, stopYm: '2026-01' }, '2027-01')).toBe('not-assignee');
  });
});

describe('assigneeOf / stopYmOf / periodOf', () => {
  it('担当者は既存のプロジェクトオーナー（ownerUserId）を読む', () => {
    expect(assigneeOf({ ownerUserId: ASSIGNEE })).toBe(ASSIGNEE);
    expect(assigneeOf({ ownerUserId: '  ' })).toBeNull();
    expect(assigneeOf({})).toBeNull();
  });

  it('中止の年月は、中止した日付の年月。中止していなければ null', () => {
    expect(stopYmOf({ lifecycle: { status: 'STOPPED', stoppedAt: '2026-12-03T01:00:00.000Z' } })).toBe('2026-12');
    expect(stopYmOf({ lifecycle: { status: 'EXCLUDED', changedAt: '2026-01-01T00:00:00.000Z' } })).toBeNull();
    expect(stopYmOf({})).toBeNull();
  });

  it('対象期間は計画の期間（startYm〜endYm）', () => {
    expect(periodOf({ plan: { period: { startYm: '2026-12', endYm: '2027-06' } } })).toEqual({ startYm: '2026-12', endYm: '2027-06' });
    expect(periodOf({})).toBeNull();
  });
});

describe('resolveActualYm：年の指定・対象期間', () => {
  const period = { startYm: '2026-12', endYm: '2027-06' };

  it('年の指定があれば、その年', () => {
    expect(resolveActualYm({ month: 3, year: { absolute: 2025 }, currentYear: 2026, period })).toEqual({ ok: true, ym: '2025-03' });
    expect(resolveActualYm({ month: 3, year: { offset: 1 }, currentYear: 2026, period: null })).toEqual({ ok: true, ym: '2027-03' });
  });

  it('年がなくても、対象期間に月が一つだけなら、その年月', () => {
    expect(resolveActualYm({ month: 3, year: null, currentYear: 2026, period })).toEqual({ ok: true, ym: '2027-03' });
    expect(resolveActualYm({ month: 12, year: null, currentYear: 2026, period })).toEqual({ ok: true, ym: '2026-12' });
  });

  it('対象期間に同じ月が二度ある（複数の年）ときは、対象年を聞き返す', () => {
    const wide = { startYm: '2026-01', endYm: '2027-12' };
    const r = resolveActualYm({ month: 3, year: null, currentYear: 2026, period: wide });
    expect(r).toMatchObject({ ok: false, reason: 'ambiguous', years: [2026, 2027] });
  });

  it('対象期間に月がなければ、理由（outside）を返す。対象期間が無ければ no-period', () => {
    expect(resolveActualYm({ month: 8, year: null, currentYear: 2026, period })).toMatchObject({ ok: false, reason: 'outside' });
    expect(resolveActualYm({ month: 3, year: null, currentYear: 2026, period: null })).toMatchObject({ ok: false, reason: 'no-period' });
  });
});
