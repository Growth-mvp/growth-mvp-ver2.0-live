jest.mock('server-only', () => ({}));

import { financeActualKeyOf } from './financeActuals';
import { authorizeFinanceActual } from './financeActualAuthorize';

const project = {
  id: 'p1', title: '配送改善',
  financeEffect: { confirmed: true, sourceNote: '見積', source: 'USER_INPUT', kind: 'COST_REDUCTION', method: 'DIRECT_AMOUNT', directAmountYen: 1_000_000, amountBasis: 'ANNUAL', startYm: '2026-04' },
  financeActuals: [{ itemKey: 'EFFECT:COST_REDUCTION', ym: '2026-11', amountYen: 100_000, recordedAt: 'old', createdAt: 'old' }],
};
function adminOf(data: unknown) {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data, error: null }) };
  return { from: () => query };
}

describe('STAGE5財務実績の承認条件', () => {
  it('所属戦略の保存済み施策・記録可能項目・変更前値を照合する', async () => {
    const result = await authorizeFinanceActual(adminOf({ departments: [{ projects: [project] }] }), {
      companyId: 'c1', strategyId: 's1', projectId: 'p1', itemKey: 'EFFECT:COST_REDUCTION', ym: '2026-11',
      expectedBeforeKey: financeActualKeyOf(project.financeActuals[0]),
    });
    expect(result).toEqual({ ok: true });
  });

  it('変更前値の競合、未登録項目、別施策を拒否する', async () => {
    const admin = adminOf({ departments: [{ projects: [project] }] });
    const base = { companyId: 'c1', strategyId: 's1', projectId: 'p1', ym: '2026-11' };
    expect(await authorizeFinanceActual(admin, { ...base, itemKey: 'EFFECT:COST_REDUCTION', expectedBeforeKey: financeActualKeyOf(null) }))
      .toEqual({ ok: false, reason: 'actual-changed' });
    expect(await authorizeFinanceActual(admin, { ...base, itemKey: 'missing', expectedBeforeKey: financeActualKeyOf(null) }))
      .toEqual({ ok: false, reason: 'item-missing' });
    expect(await authorizeFinanceActual(admin, { ...base, projectId: 'p2', itemKey: 'EFFECT:COST_REDUCTION', expectedBeforeKey: '' }))
      .toEqual({ ok: false, reason: 'project-missing' });
    expect(await authorizeFinanceActual(adminOf({ departments: [{ projects: [{ ...project, lifecycle: { status: 'EXCLUDED' } }] }] }), {
      ...base, itemKey: 'EFFECT:COST_REDUCTION', expectedBeforeKey: financeActualKeyOf(project.financeActuals[0]),
    })).toEqual({ ok: false, reason: 'project-missing' });
  });
});
