import { appendActionToBundle } from './appendAction';
it('既存番号を保ち、期間外・重複・上限超過を拒否する', () => {
  const bundle = { plan: { period: { startYm: '2027-01', endYm: '2027-12' }, section2: { actions: [{ order: 1, title: '既存' }] } } };
  const action = { title: '追加', ownerRole: '担当', dueYm: '2027-03' };
  const next = appendActionToBundle(bundle, action) as typeof bundle;
  expect(next.plan.section2.actions[1]).toMatchObject({ order: 2, title: '追加' });
  expect(bundle.plan.section2.actions).toHaveLength(1);
  expect(() => appendActionToBundle(bundle, { ...action, dueYm: '2028-01' })).toThrow();
  expect(() => appendActionToBundle(bundle, { ...action, title: '既存' })).toThrow();
  expect(() => appendActionToBundle({ plan: { ...bundle.plan, section2: { actions: Array.from({ length: 8 }, (_, i) => ({ order: i + 1, title: `既存${i}` })) } } }, action)).toThrow();
});
