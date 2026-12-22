import { SAMPLE_PLANS } from './fixtures';
import { INITIAL_PLAN_STATE, applyEdit, computePlanView, enterEdit, setDraftValue } from './planState';

const base = SAMPLE_PLANS.find((s) => s.id === 'growth')!.bundle as Record<string, any>;

function withOwner(overrides: { flag?: boolean; candidates?: string[]; name?: string | null }) {
  const bundle = structuredClone(base);
  if (overrides.flag !== undefined) bundle.autoPilotOwnerProvisional = overrides.flag;
  if (overrides.candidates) bundle.context.ownerCandidates = overrides.candidates;
  if (overrides.name !== undefined) bundle.plan.section5.responsible.name = overrides.name;
  if (bundle.plan.section5.responsible.name === null) {
    bundle.plan.responsibleSuggestion = bundle.context.ownerCandidates[0] ?? null;
  }
  return bundle;
}

describe('AutoPilot計画の担当の仮置き（STARTゲート）', () => {
  it('フラグがない通常の計画は、責任者が確定されるまで開始できない', () => {
    const view = computePlanView(withOwner({ flag: false, name: null, candidates: ['営業部'] }), INITIAL_PLAN_STATE);
    expect(view.gate.startable).toBe(false);
    expect(view.gate.blockers).toContain('実行責任者を確定してください');
  });

  it('フラグがあり担当候補がある計画は、仮置きで開始の判定を通す', () => {
    const view = computePlanView(withOwner({ flag: true, name: null, candidates: ['営業部'] }), INITIAL_PLAN_STATE);
    expect(view.gate.startable).toBe(true);
    const owner = view.d.tasks.find((t: { id: string }) => t.id === 'owner');
    expect(owner?.done).toBe(true);
    expect(view.d.sections[4].blocks[0].responsible.provisional).toBe(true);
  });

  it('フラグがあっても担当候補がなければ、開始できない', () => {
    const view = computePlanView(withOwner({ flag: true, name: null, candidates: [] }), INITIAL_PLAN_STATE);
    expect(view.gate.startable).toBe(false);
  });

  it('利用者が責任者を編集したら、仮置きの表示は消え、通常の確定の判定になる', () => {
    let state = enterEdit(INITIAL_PLAN_STATE);
    state = setDraftValue(state, 'responsible', '別の担当者');
    state = applyEdit(state);
    const view = computePlanView(withOwner({ flag: true, name: null, candidates: ['営業部'] }), state);
    expect(view.d.sections[4].blocks[0].responsible.provisional).toBe(false);
    expect(view.gate.startable).toBe(true);
  });
});
