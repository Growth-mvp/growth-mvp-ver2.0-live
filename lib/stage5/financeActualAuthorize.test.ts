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

describe('STAGE5財務実績の承認条件：所属の範囲', () => {
  function adminWith(rows: Array<Record<string, unknown>>) {
    return {
      from: () => {
        const filters: Record<string, unknown> = {};
        const query = {
          select: () => query,
          eq: (key: string, value: unknown) => { filters[key] = value; return query; },
          maybeSingle: async () => ({
            data: rows.find((r) => Object.entries(filters).every(([k, v]) => r[k] === v)) ?? null,
            error: null,
          }),
        };
        return query;
      },
    };
  }
  const rows = [
    { id: 's1', company_id: 'c1', departments: [{ projects: [project] }] },
    { id: 's2', company_id: 'c2', departments: [{ projects: [project] }] },
  ];
  const base = { projectId: 'p1', itemKey: 'EFFECT:COST_REDUCTION', ym: '2026-11', expectedBeforeKey: financeActualKeyOf(project.financeActuals[0]) };

  it('同じ会社・同じ戦略の施策だけを照合する', async () => {
    expect(await authorizeFinanceActual(adminWith(rows), { ...base, companyId: 'c1', strategyId: 's1' })).toEqual({ ok: true });
  });

  it('別の戦略の指定では、同じ施策IDでも拒否する', async () => {
    expect(await authorizeFinanceActual(adminWith(rows), { ...base, companyId: 'c1', strategyId: 's2' }))
      .toEqual({ ok: false, reason: 'project-missing' });
  });

  it('別の会社の指定では、戦略が同じでも拒否する（他社データを読まない）', async () => {
    expect(await authorizeFinanceActual(adminWith(rows), { ...base, companyId: 'c2', strategyId: 's1' }))
      .toEqual({ ok: false, reason: 'project-missing' });
  });
});
